// Reading a typed delete command line for the delete confirmation (D51). The rule is to fail towards
// asking: only a line with ONE literal target and flags we know is "resolved"; a variable, a glob,
// several targets, command substitution, an operator, a `~`, an unknown flag or a nested shell makes
// it "unresolved", and an unresolved delete is never described or sent to the Trash.

import { commandIndex, segmentDeletes, wordOf, isDeleteWord } from "./commandWords.ts";
import type { ShellKind } from "./shellQuote.ts";

export type Unresolved = "variable" | "glob" | "several" | "none" | "operator" | "flag" | "tilde" | "wrapped";

export interface DeleteAnalysis {
  /** The delete command word (`rm`, `rmdir`, `del`, `rd`, `remove-item`). */
  word: string;
  /** The line asks to delete folders and their contents (`rm -r`, `rmdir`, `rd`, `del /s`, `-Recurse`). */
  recursive: boolean;
  /** The single literal target, or null when it cannot be known with certainty. */
  target: string | null;
  reason: Unresolved | null;
}

interface Token {
  value: string;
  /** Something the shell would expand or interpret. */
  variable: boolean;
  glob: boolean;
  /** An unquoted `,` (PowerShell) or `,` `=` (cmd): the shell reads several arguments here. */
  separator: boolean;
  /** Any part was quoted (so `*` is literal text). */
  quoted: boolean;
}


/** Splits into tokens. `operator` is true when the line has `; | & < > ( )`, a comment or a line break outside quotes. */
export function tokenize(line: string, shell: ShellKind): { tokens: Token[]; segments: Token[][]; operator: boolean } {
  const tokens: Token[] = [];
  const segments: Token[][] = [[]];
  let operator = false;
  let cur: Token | null = null;
  const push = () => {
    if (cur) {
      tokens.push(cur);
      segments[segments.length - 1].push(cur);
    }
    cur = null;
  };
  const split = () => {
    push();
    if (segments[segments.length - 1].length > 0) segments.push([]);
  };
  const ensure = (): Token => (cur ??= { value: "", variable: false, glob: false, separator: false, quoted: false });
  const escapeCh = shell === "posix" ? "\\" : shell === "powershell" ? "`" : "^";
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (/\s/.test(c)) {
      if (c === "\n" || c === "\r") {
        operator = true;
        split();
      } else push();
      i++;
    } else if (c === "'" && shell !== "cmd") {
      const t = ensure();
      t.quoted = true;
      i++;
      while (i < line.length) {
        if (line[i] === "'") {
          if (shell === "powershell" && line[i + 1] === "'") {
            t.value += "'";
            i += 2;
            continue;
          }
          break;
        }
        t.value += line[i++];
      }
      i++;
    } else if (c === '"') {
      const t = ensure();
      t.quoted = true;
      i++;
      while (i < line.length && line[i] !== '"') {
        const d = line[i];
        if (d === escapeCh && shell !== "cmd" && i + 1 < line.length) {
          t.value += line[i + 1];
          i += 2;
          continue;
        }
        if (d === "$" || d === "`" || (shell === "cmd" && d === "%")) t.variable = true;
        t.value += d;
        i++;
      }
      i++;
    } else if (c === escapeCh && i + 1 < line.length) {
      const t = ensure();
      t.value += line[i + 1];
      i += 2;
    } else if (/[;|&<>()]/.test(c) || (c === "#" && !cur)) {
      operator = true;
      split();
      i++;
    } else {
      const t = ensure();
      if (c === "$" || c === "`" || (shell === "cmd" && c === "%")) t.variable = true;
      if (/[*?[\]{}]/.test(c)) t.glob = true;
      if ((shell === "powershell" && c === ",") || (shell === "cmd" && (c === "," || c === "="))) t.separator = true;
      t.value += c;
      i++;
    }
  }
  push();
  return { tokens, segments: segments.filter((x) => x.length > 0), operator };
}

const POSIX_FLAG = /^-[rRfvdIiP]+$|^--(recursive|force|verbose|dir|preserve-root)$/;
const POSIX_RMDIR_FLAG = /^-[pv]+$|^--(parents|verbose|ignore-fail-on-non-empty)$/;
const CMD_FLAG = /^\/[sqfp]$/i;
const PS_FLAG = /^-(r|re|rec|recu|recur|recurs|recurse|fo|for|forc|force|verbose)$/i;

/**
 * Reads a command line. Returns null when it is not a delete command at all. A line with an
 * operator is a delete when any word in it is one, always unresolved and treated as recursive
 * (the safe side for a question).
 */
export function analyzeDeleteLine(line: string, shell: ShellKind): DeleteAnalysis | null {
  const { tokens, segments, operator } = tokenize(line, shell);
  if (operator) {
    const hit = segments.find((sg) => segmentDeletes(sg.map((t) => t.value)));
    return hit ? { word: wordOf(hit[commandIndex(hit.map((t) => t.value))].value), recursive: true, target: null, reason: "operator" } : null;
  }
  const values = tokens.map((t) => t.value);
  if (!segmentDeletes(values)) return null;
  const i = commandIndex(values);
  const first = tokens[i];
  // `xargs rm`, `find -exec rm`: the delete is handed on, so what it deletes is not known here.
  if (!isDeleteWord(first.value)) return { word: wordOf(first.value), recursive: true, target: null, reason: "wrapped" };
  const word = wordOf(first.value);
  let recursive = word === "rmdir" || word === "rd";
  let unknownFlag = false;
  const targets: Token[] = [];
  let endOfFlags = false;
  const args = tokens.slice(i + 1);
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    const v = a.value;
    if (!endOfFlags && !a.quoted && v === "--" && shell === "posix") {
      endOfFlags = true;
    } else if (!endOfFlags && !a.quoted && shell === "powershell" && /^-(path|literalpath)$/i.test(v) && k + 1 < args.length) {
      targets.push(args[++k]);
    } else if (!endOfFlags && !a.quoted && shell === "posix" && v.startsWith("-") && v.length > 1) {
      if (word === "rmdir" ? POSIX_RMDIR_FLAG.test(v) : POSIX_FLAG.test(v)) {
        if (/^-[a-zA-Z]*[rR]|^--recursive$/.test(v)) recursive = true;
      } else unknownFlag = true;
    } else if (!endOfFlags && !a.quoted && shell === "cmd" && /^\/[A-Za-z]/.test(v) && v.length <= 3) {
      if (CMD_FLAG.test(v)) {
        if (/^\/s$/i.test(v)) recursive = true;
      } else unknownFlag = true;
    } else if (!endOfFlags && !a.quoted && shell === "powershell" && v.startsWith("-") && v.length > 1) {
      if (PS_FLAG.test(v)) {
        if (/^-r/i.test(v)) recursive = true;
      } else unknownFlag = true;
    } else {
      targets.push(a);
    }
  }
  let reason: Unresolved | null = null;
  if (unknownFlag) reason = "flag";
  else if (targets.length === 0) reason = "none";
  else if (targets.length > 1) reason = "several";
  else if (targets[0].separator) reason = "several";
  else if (targets[0].variable) reason = "variable";
  else if (targets[0].glob) reason = "glob";
  else if (targets[0].value.startsWith("~")) reason = "tilde";
  else if (targets[0].value === "") reason = "none";
  return { word, recursive, target: reason ? null : targets[0].value, reason };
}
