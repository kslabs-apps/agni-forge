// Intelligent Autocomplete ranker & safe PTY delta generator.
// Merges: (1) local frecency command history, (2) CLI subcommand/flag specs,
// (3) dynamic git/project context (branches, scripts, targets, SSH hosts),
// (4) cached $PATH executables, and (5) fast filesystem paths.

import { CLI_SPECS, type ArgHint } from "./cliSpecs.ts";
import { parseCommandContext, type CommandContext } from "./cmdLexer.ts";
import { fuzzyScore } from "./text.ts";
import { canEscape, escapePosix, needsQuoting, quoteForShell, type PathForm, type ShellKind } from "./shellQuote.ts";
import type { GitRefs, PathCandidate, ProjectRecipe, RankedHistory } from "./tauri.ts";

export type SuggestionKind = "history" | "subcommand" | "flag" | "branch" | "script" | "path" | "command" | "host";

export interface Suggestion {
  id: string;
  label: string;
  /** Text inserted for the current token (or full line when `replacesWholeLine` is true). */
  insert: string;
  detail: string;
  kind: SuggestionKind;
  score: number;
  replacesWholeLine?: boolean;
  /** Append a trailing space when accepted (e.g. subcommand or flag). */
  appendSpace?: boolean;
  /** Path suggestions only: how a name with a space or other special character is written. */
  form?: PathForm;
}

export interface CompletionInput {
  line: string;
  history: RankedHistory[];
  gitRefs: GitRefs | null;
  recipes: ProjectRecipe[];
  pathCandidates: PathCandidate[];
  pathCommands: string[];
  sshHosts: string[];
  /** Active shell's quoting rules (default `posix`). */
  shell?: ShellKind;
  /** The app runs on Windows: PowerShell and Command Prompt paths end folders with a backslash. */
  windows?: boolean;
}

export interface CompletionResult {
  context: CommandContext;
  /** Inline translucent ghost suffix shown directly at the terminal cursor, or "". */
  ghostSuffix: string;
  /** Full command represented by `ghostSuffix`. */
  ghostFull: string;
  items: Suggestion[];
  /** Whether the active cursor position wants filesystem path candidates from Rust. */
  needsPaths: boolean;
  dirsOnly: boolean;
}

/**
 * Rust lists folders with `/`. In PowerShell and Command Prompt on Windows a folder ends with `\`
 * unless the word being completed already uses `/` (FG-014).
 */
export function windowsSeparator(p: PathCandidate, typed: string): PathCandidate {
  if (typed.includes("/") || !p.insert.endsWith("/")) return p;
  return { ...p, insert: p.insert.slice(0, -1) + "\\", label: p.label.endsWith("/") ? p.label.slice(0, -1) + "\\" : p.label };
}

/** Determines whether the cursor context should query Rust for filesystem path completion. */
export function pathHintForContext(ctx: CommandContext): { needsPaths: boolean; dirsOnly: boolean } {
  const tok = ctx.currentToken;
  if (/^(\.\.?[\\/]|[\\/]|~|[A-Za-z]:\\)/.test(tok)) {
    return { needsPaths: true, dirsOnly: ctx.command === "cd" || ctx.command === "mkdir" };
  }
  const spec = CLI_SPECS[ctx.command];
  if (!spec) return { needsPaths: ctx.slot === "arg" && tok.length > 0, dirsOnly: false };
  const sub = spec.subcommands?.find((s) => s.name === ctx.subcommands[0]);
  const flagObj = [...(sub?.flags ?? []), ...(spec.flags ?? [])].find((f) => f.name === ctx.prevFlag || f.alias === ctx.prevFlag);
  const hint: ArgHint = (ctx.slot === "flagValue" ? flagObj?.arg : undefined) ?? sub?.arg ?? spec.arg ?? "none";
  if (hint === "dir") return { needsPaths: true, dirsOnly: true };
  if (hint === "file") return { needsPaths: true, dirsOnly: false };
  return { needsPaths: false, dirsOnly: false };
}

/** Computes ranked inline ghost text + structured completion popup items. */
export function buildCompletions(input: CompletionInput): CompletionResult {
  const ctx = parseCommandContext(input.line, input.shell ?? "posix");
  const { needsPaths, dirsOnly } = pathHintForContext(ctx);
  const trimmed = input.line;
  const items: Suggestion[] = [];
  const seen = new Set<string>();
  const add = (s: Suggestion) => {
    const key = `${s.kind}:${s.insert}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(s);
  };

  // 1. Inline ghost suggestion from top prefix-matching successful history entry.
  let ghostSuffix = "";
  let ghostFull = "";
  if (trimmed.trim().length >= 2) {
    const lower = trimmed.toLowerCase();
    const topHist = input.history.find((h) => h.exitCode === 0 && h.command.toLowerCase().startsWith(lower) && h.command.length > trimmed.length);
    if (topHist) {
      ghostFull = topHist.command;
      ghostSuffix = topHist.command.slice(trimmed.length);
    }
  }

  // 2. Command-position completions: CLI specs + $PATH commands + top history commands.
  if (ctx.slot === "command") {
    const tok = ctx.currentToken;
    for (const h of input.history.slice(0, 6)) {
      const sc = tok ? fuzzyScore(tok, h.command) : 5;
      if (sc >= 0) {
        add({
          id: `hist:${h.command}`,
          label: h.command,
          insert: h.command,
          detail: `history (${h.count}×)`,
          kind: "history",
          score: 80 + sc + Math.min(20, h.score * 5),
          replacesWholeLine: true,
        });
      }
    }
    if (tok.length >= 1) {
      for (const spec of Object.values(CLI_SPECS)) {
        const sc = matchPrefixOrFuzzy(tok, spec.name);
        if (sc >= 0) {
          add({ id: `cmd:${spec.name}`, label: spec.name, insert: spec.name, detail: spec.desc, kind: "command", score: 65 + sc, appendSpace: true });
        }
      }
      for (const bin of input.pathCommands) {
        const sc = matchPrefixOrFuzzy(tok, bin);
        if (sc >= 0) {
          add({ id: `bin:${bin}`, label: bin, insert: bin, detail: "PATH", kind: "command", score: 45 + sc, appendSpace: true });
          if (items.length > 40) break;
        }
      }
    }
  } else {
    const spec = CLI_SPECS[ctx.command];
    const sub = spec?.subcommands?.find((s) => s.name === ctx.subcommands[0]);
    const tok = ctx.currentToken;

    // 3. Subcommands
    if (ctx.slot === "subcommand" && spec?.subcommands) {
      for (const scmd of spec.subcommands) {
        const sc = tok ? matchPrefixOrFuzzy(tok, scmd.name) : 10;
        if (sc >= 0) {
          add({ id: `sub:${scmd.name}`, label: scmd.name, insert: scmd.name, detail: scmd.desc, kind: "subcommand", score: 90 + sc, appendSpace: true });
        }
      }
    }

    // 4. Flags
    const flags = [...(sub?.flags ?? []), ...(spec?.flags ?? [])];
    if (ctx.slot === "flag" || (ctx.afterSpace && flags.length > 0 && ctx.slot !== "flagValue")) {
      for (const f of flags) {
        if (ctx.usedFlags.includes(f.name) || (f.alias && ctx.usedFlags.includes(f.alias))) continue;
        const sc = tok ? matchPrefixOrFuzzy(tok, f.name) : 5;
        if (sc >= 0) {
          add({
            id: `flag:${f.name}`,
            label: f.alias ? `${f.name}, ${f.alias}` : f.name,
            insert: f.name,
            detail: f.desc,
            kind: "flag",
            score: (ctx.slot === "flag" ? 95 : 40) + sc,
            appendSpace: true,
          });
        }
      }
    }

    // 5. Dynamic context arguments (git branches/tags/remotes/changed files, npm scripts, make targets, SSH hosts)
    const flagObj = flags.find((f) => f.name === ctx.prevFlag || f.alias === ctx.prevFlag);
    const argHint: ArgHint = (ctx.slot === "flagValue" ? flagObj?.arg : undefined) ?? sub?.arg ?? spec?.arg ?? "none";

    if (argHint === "branch" && input.gitRefs) {
      for (const b of input.gitRefs.branches) {
        const sc = tok ? matchPrefixOrFuzzy(tok, b) : 12;
        if (sc >= 0) add({ id: `br:${b}`, label: b, insert: b, detail: "git branch", kind: "branch", score: 92 + sc });
      }
    }
    if (argHint === "tag" && input.gitRefs) {
      for (const tg of input.gitRefs.tags) {
        const sc = tok ? matchPrefixOrFuzzy(tok, tg) : 10;
        if (sc >= 0) add({ id: `tag:${tg}`, label: tg, insert: tg, detail: "git tag", kind: "branch", score: 88 + sc });
      }
    }
    if (argHint === "remote" && input.gitRefs) {
      for (const rm of input.gitRefs.remotes) {
        const sc = tok ? matchPrefixOrFuzzy(tok, rm) : 10;
        if (sc >= 0) add({ id: `rem:${rm}`, label: rm, insert: rm, detail: "git remote", kind: "branch", score: 88 + sc, appendSpace: true });
      }
    }
    if (argHint === "changedFile" && input.gitRefs) {
      for (const f of input.gitRefs.changedFiles) {
        const sc = tok ? matchPrefixOrFuzzy(tok, f) : 12;
        if (sc >= 0) add({ id: `chg:${f}`, label: f, insert: f, detail: "modified", kind: "path", score: 95 + sc });
      }
    }
    if (argHint === "npmScript") {
      for (const r of input.recipes.filter((x) => x.source === "npm")) {
        const scriptName = r.id.replace(/^pkg:/, "");
        const sc = tok ? matchPrefixOrFuzzy(tok, scriptName) : 12;
        if (sc >= 0) add({ id: `scr:${scriptName}`, label: scriptName, insert: scriptName, detail: r.description, kind: "script", score: 96 + sc });
      }
    }
    if (argHint === "makeTarget") {
      for (const r of input.recipes.filter((x) => x.source === "make" || x.source === "just")) {
        const target = r.id.replace(/^(make|just):/, "");
        const sc = tok ? matchPrefixOrFuzzy(tok, target) : 12;
        if (sc >= 0) add({ id: `mk:${target}`, label: target, insert: target, detail: r.description || r.source, kind: "script", score: 94 + sc });
      }
    }
    if (argHint === "sshHost") {
      for (const h of input.sshHosts) {
        const sc = tok ? matchPrefixOrFuzzy(tok, h) : 12;
        if (sc >= 0) add({ id: `ssh:${h}`, label: h, insert: h, detail: "~/.ssh/config", kind: "host", score: 95 + sc });
      }
    }

    // 6. Filesystem path candidates. Names with a space or other shell-special character are
    // offered in every form the active shell accepts (escaped and quoted on zsh/bash, quoted on
    // PowerShell and cmd); a token that already opened a quote is completed inside that quote.
    const shell = input.shell ?? "posix";
    for (const raw of input.pathCandidates) {
      const p = input.windows && shell !== "posix" ? windowsSeparator(raw, tok) : raw;
      const base = (p.kind === "dir" ? 85 : 80) + (tok && p.label.toLowerCase().startsWith(tok.toLowerCase()) ? 15 : 0);
      const forms: { form: PathForm; insert: string; bonus: number }[] = [];
      if (ctx.openQuote) {
        forms.push({ form: "quoted", insert: quoteForShell(p.insert, shell, ctx.openQuote), bonus: 0 });
      } else if (!needsQuoting(p.insert, shell)) {
        forms.push({ form: "plain", insert: p.insert, bonus: 0 });
      } else {
        if (shell === "posix" && canEscape(p.insert)) forms.push({ form: "escaped", insert: escapePosix(p.insert), bonus: 0 });
        forms.push({ form: "quoted", insert: quoteForShell(p.insert, shell), bonus: -0.5 });
      }
      for (const f of forms) {
        add({
          id: `path:${f.form}:${p.insert}`,
          label: f.form === "plain" ? p.label : f.insert,
          insert: f.insert,
          detail: p.kind === "dir" ? "folder" : "file",
          kind: "path",
          score: base + f.bonus,
          form: f.form,
        });
      }
    }

    // 7. History matches for full line
    for (const h of input.history.slice(0, 5)) {
      if (h.command.toLowerCase().startsWith(trimmed.toLowerCase()) && h.command.length > trimmed.length) {
        add({
          id: `hist:${h.command}`,
          label: h.command,
          insert: h.command,
          detail: `history (${h.count}×)`,
          kind: "history",
          score: 75 + Math.min(20, h.score * 4),
          replacesWholeLine: true,
        });
      }
    }
  }

  items.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
  return {
    context: ctx,
    ghostSuffix,
    ghostFull,
    items: items.slice(0, 12),
    needsPaths,
    dirsOnly,
  };
}

function matchPrefixOrFuzzy(query: string, candidate: string): number {
  const q = query.toLowerCase();
  const c = candidate.toLowerCase();
  if (c.startsWith(q)) return 25 - (c.length - q.length) * 0.05;
  return fuzzyScore(q, c);
}

/**
 * Computes the exact byte sequence to write to the PTY to accept `suggestion` safely:
 * prefers pure suffix insertion when possible (zero backspaces), otherwise emits `\x7f`
 * for the replaced token length followed by the replacement text.
 */
export function ptyDeltaForSuggestion(ctx: CommandContext, s: Suggestion): string {
  const trail = s.appendSpace && !s.insert.endsWith("/") && !s.insert.endsWith("\\") ? " " : "";
  if (s.replacesWholeLine) {
    if (s.insert.startsWith(ctx.line)) return s.insert.slice(ctx.line.length);
    return "\x7f".repeat(ctx.line.length) + s.insert;
  }
  const fullInsert = s.insert + trail;
  if (ctx.rawToken && fullInsert.startsWith(ctx.rawToken)) {
    return fullInsert.slice(ctx.rawToken.length);
  }
  return "\x7f".repeat(ctx.rawTokenLength) + fullInsert;
}
