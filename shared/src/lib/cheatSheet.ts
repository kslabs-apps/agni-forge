// Offline command cheat-sheet (Cmd+/ on macOS, Ctrl+/ on Windows): plain-language descriptions
// of the everyday terminal commands, in English and Hindi, with a live filter. Nothing here
// touches the network or runs a command; choosing a line only copies it.

import type { Platform } from "./keys.ts";

export interface CheatEntry {
  /** Key of the description: "cheat.<id>" in the language files. */
  id: string;
  /** The command as typed in zsh, bash and fish. */
  cmd: string;
  /** The same thing in PowerShell, when the unix command does not work there. */
  win?: string;
}

export const CHEATS: readonly CheatEntry[] = [
  { id: "pwd", cmd: "pwd" },
  { id: "ls", cmd: "ls -l" },
  { id: "lsa", cmd: "ls -la", win: "ls -Force" },
  { id: "cd", cmd: "cd <folder>" },
  { id: "cdup", cmd: "cd .." },
  { id: "cdhome", cmd: "cd ~", win: "cd ~" },
  { id: "mkdir", cmd: "mkdir <folder>" },
  { id: "touch", cmd: "touch <file>", win: "New-Item <file>" },
  { id: "cp", cmd: "cp <from> <to>" },
  { id: "cpr", cmd: "cp -R <from> <to>", win: "cp -Recurse <from> <to>" },
  { id: "mv", cmd: "mv <from> <to>" },
  { id: "rm", cmd: "rm <file>" },
  { id: "rmr", cmd: "rm -r <folder>", win: "rm -Recurse <folder>" },
  { id: "cat", cmd: "cat <file>" },
  { id: "less", cmd: "less <file>", win: "more <file>" },
  { id: "head", cmd: "head -n 20 <file>", win: "Get-Content <file> -TotalCount 20" },
  { id: "tail", cmd: "tail -n 20 <file>", win: "Get-Content <file> -Tail 20" },
  { id: "tailf", cmd: "tail -f <file>", win: "Get-Content <file> -Wait" },
  { id: "grep", cmd: "grep <text> <file>", win: "Select-String <text> <file>" },
  { id: "grepr", cmd: "grep -rn <text> .", win: "Select-String <text> -Path * -Recurse" },
  { id: "find", cmd: "find . -name <name>", win: "Get-ChildItem -Recurse -Filter <name>" },
  { id: "wc", cmd: "wc <file>", win: "Get-Content <file> | Measure-Object -Line -Word -Character" },
  { id: "echo", cmd: "echo <text>" },
  { id: "clear", cmd: "clear", win: "cls" },
  { id: "history", cmd: "history" },
  { id: "which", cmd: "which <command>", win: "Get-Command <command>" },
  { id: "man", cmd: "man <command>", win: "Get-Help <command>" },
  { id: "chmod", cmd: "chmod +x <file>" },
  { id: "ps", cmd: "ps aux", win: "Get-Process" },
  { id: "kill", cmd: "kill <pid>", win: "Stop-Process -Id <pid>" },
  { id: "top", cmd: "top", win: "Get-Process | Sort-Object CPU -Descending" },
  { id: "df", cmd: "df -h", win: "Get-PSDrive" },
  { id: "du", cmd: "du -sh <folder>" },
  { id: "open", cmd: "open <path>", win: "ii <path>" },
  { id: "curl", cmd: "curl -O <url>", win: "Invoke-WebRequest <url> -OutFile <file>" },
  { id: "tar", cmd: "tar -xzf <file.tar.gz>" },
  { id: "gitstatus", cmd: "git status" },
  { id: "gitadd", cmd: "git add -A" },
  { id: "gitcommit", cmd: 'git commit -m "<note>"' },
  { id: "gitlog", cmd: "git log --oneline -10" },
  { id: "gitdiff", cmd: "git diff" },
];

/** The command as it is typed on this system. */
export function commandFor(e: CheatEntry, platform: Platform): string {
  return platform === "windows" && e.win ? e.win : e.cmd;
}

/**
 * The entries that match `query`, best first; all of them in their own order when the query is
 * empty. Every word of the query must be found in the command, its description in the
 * interface language or its English description (so "delete" finds `rm` in Hindi too).
 * `describe` gives the description of an entry in a language.
 */
export function filterCheats(
  query: string,
  platform: Platform,
  describe: (id: string, lang: "ui" | "en") => string,
): CheatEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...CHEATS];
  const scored: { e: CheatEntry; score: number; i: number }[] = [];
  CHEATS.forEach((e, i) => {
    const cmd = commandFor(e, platform).toLowerCase();
    const ui = describe(e.id, "ui").toLowerCase();
    const en = describe(e.id, "en").toLowerCase();
    let score = 0;
    for (const w of words) {
      if (cmd === w) score += 10;
      else if (cmd.startsWith(w)) score += 6;
      else if (cmd.includes(w)) score += 3;
      else if (ui.includes(w) || en.includes(w)) score += 1;
      else return;
    }
    scored.push({ e, score, i });
  });
  return scored.sort((a, b) => b.score - a.score || a.i - b.i).map((x) => x.e);
}

/** The index after moving `by` steps in a list of `n`, wrapping round at both ends. */
export function moveSelection(index: number, by: number, n: number): number {
  if (n <= 0) return 0;
  return (((index + by) % n) + n) % n;
}
