// Recovery hint for an unquoted path with spaces: `cd KS Project` makes zsh answer
// `cd: string not in pwd: KS`, bash `cd: too many arguments` and PowerShell a positional-parameter
// error. When the command failed and joining some of its plain words with spaces names an existing
// file or folder in the working directory, this returns the command with that name quoted.
// Nothing is run; the app only offers the corrected text.

import { mayDelete, realWord } from "./commandWords.ts";
import { tokenize } from "./deleteCommand.ts";
import { quoteForShell, type ShellKind } from "./shellQuote.ts";

interface Word {
  start: number;
  end: number;
  plain: boolean;
  value: string;
}

const MAX_WORDS_JOINED = 6;
const MAX_READINGS = 8;

/** How the failed command's fix-it hint is shown (D50): one bar, or a drop-down of every reading. */
export type CommandClass = "ordinary" | "grep" | "delete";

/** The command's own word, past prefixes such as `sudo -u x`, `time`, `env`, lower case. */
export function commandWord(command: string): string {
  const { segments } = tokenize(command, "posix");
  return segments.length > 0 ? realWord(segments[0].map((t) => t.value)) : "";
}

/**
 * `delete` when any command in the line deletes (a delete word, also behind `sudo -u x`, `time`, `env`,
 * `nice`, `nohup`, `exec`, `xargs`, `find -exec`, or after `&&`, `;`, `|`); `grep` when one is grep.
 */
export function commandClass(command: string, shell: ShellKind = "posix"): CommandClass {
  const { segments } = tokenize(command, shell);
  const lists = segments.map((sg) => sg.map((t) => t.value));
  if (lists.some((v) => mayDelete(v))) return "delete";
  if (lists.some((v) => realWord(v) === "grep")) return "grep";
  return "ordinary";
}

function words(command: string): Word[] {
  const out: Word[] = [];
  let i = 0;
  while (i < command.length) {
    if (/\s/.test(command[i])) {
      i++;
      continue;
    }
    const start = i;
    let plain = true;
    let quote = "";
    while (i < command.length && (quote || !/\s/.test(command[i]))) {
      const c = command[i];
      if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'" || c === "\\" || c === "`") {
        plain = false;
        if (c === '"' || c === "'") quote = c;
        else i++;
      }
      i++;
    }
    const raw = command.slice(start, i);
    out.push({ start, end: i, plain: plain && !/[|&;<>$*?]/.test(raw), value: raw });
  }
  return out;
}

/**
 * Returns the corrected command line, or null when no run of two or more plain words joins to an
 * existing name. `entries` are the names (no trailing separator) in the directory the command ran in.
 */
export function fixSplitPathCommand(command: string, entries: readonly string[], shell: ShellKind): string | null {
  const ws = words(command);
  const names = new Set(entries);
  for (let first = 1; first < ws.length; first++) {
    if (!ws[first].plain || ws[first].value.startsWith("-")) continue;
    let last = first;
    while (last + 1 < ws.length && ws[last + 1].plain && last + 1 - first < MAX_WORDS_JOINED) last++;
    for (let end = last; end > first; end--) {
      const joined = command.slice(ws[first].start, ws[end].end);
      if (!/\s/.test(joined)) continue;
      const hit = [joined, joined.replace(/\s+/g, " ")].find((j) => names.has(j));
      if (hit) {
        return command.slice(0, ws[first].start) + quoteForShell(hit, shell) + command.slice(ws[end].end);
      }
    }
  }
  return null;
}

/** Plain arguments to look up in the directory (at most 6, only when two or more are side by side). */
export function splitPathLookupWords(command: string): string[] {
  const ws = words(command).slice(1);
  const plain = ws.filter((w) => w.plain && !w.value.startsWith("-")).map((w) => w.value);
  return plain.length >= 2 ? [...new Set(plain)].slice(0, MAX_WORDS_JOINED) : [];
}

/** One way to read a command whose path was split at spaces. */
export interface Reading {
  /** The whole command with the joined names quoted for the shell. */
  command: string;
  /** The names that were joined (each is a file or folder in the folder). */
  names: string[];
  /** For `grep`: whether a joined name sits where the search text goes or where a file goes. */
  roles: ("pattern" | "path")[];
}

/**
 * Every way of joining side-by-side plain words into names that exist in the folder, other words
 * left exactly as typed (so `rm My Docs Old` where `My Docs` and `Old` both exist reads as
 * `rm "My Docs" Old`, and as `rm "My Docs Old"` when that exists too). Longest joins first, at most 8.
 * Nothing is run; the app only offers the text.
 */
export function splitPathReadings(command: string, entries: readonly string[], shell: ShellKind): Reading[] {
  const ws = words(command);
  const names = new Set(entries);
  const out: Reading[] = [];
  let firstNonFlag = -1;
  for (let i = 1; i < ws.length; i++) {
    if (ws[i].plain && !ws[i].value.startsWith("-")) {
      firstNonFlag = i;
      break;
    }
  }
  const nameFor = (a: number, b: number): string | null => {
    const joined = command.slice(ws[a].start, ws[b].end);
    return [joined, joined.replace(/\s+/g, " ")].find((j) => names.has(j)) ?? null;
  };
  // Depth-first over the words; `picked` holds the chosen joins as [firstWord, lastWord, name].
  const walk = (i: number, picked: [number, number, string][]): void => {
    if (out.length >= MAX_READINGS) return;
    if (i >= ws.length) {
      if (picked.length === 0) return;
      let text = command;
      for (const [a, b, name] of [...picked].reverse()) text = text.slice(0, ws[a].start) + quoteForShell(name, shell) + text.slice(ws[b].end);
      out.push({
        command: text,
        names: picked.map((p) => p[2]),
        roles: picked.map((p) => (p[0] === firstNonFlag ? "pattern" : "path")),
      });
      return;
    }
    const w = ws[i];
    if (i >= 1 && w.plain && !w.value.startsWith("-")) {
      let last = i;
      while (last + 1 < ws.length && ws[last + 1].plain && !ws[last + 1].value.startsWith("-") && last + 1 - i < MAX_WORDS_JOINED) last++;
      for (let end = last; end > i; end--) {
        const hit = nameFor(i, end);
        if (hit) walk(end + 1, [...picked, [i, end, hit]]);
      }
    }
    walk(i + 1, picked);
  };
  walk(1, []);
  return out;
}
