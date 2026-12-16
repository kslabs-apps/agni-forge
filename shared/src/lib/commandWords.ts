// One definition of "which word of a command is the command", shared by the fix-it classes
// (`spaceFix.ts`) and the delete review (`deleteCommand.ts`), so a delete wrapped in `sudo -u x`,
// `time`, `env`, `nice -n 5`, `nohup`, `exec`, `noglob`, `xargs` or `find -exec` is never read as an
// ordinary command (D50, D51).

export const DELETE_WORDS = new Set(["rm", "rmdir", "del", "rd", "remove-item"]);

/** Prefix programs and the options of each that take a value (the next word). */
const PREFIXES: Record<string, ReadonlySet<string>> = {
  sudo: new Set(["-u", "-g", "-h", "-p", "-C", "-r", "-t", "-T", "-U", "-D", "-R"]),
  doas: new Set(["-u", "-C"]),
  env: new Set(["-u", "-C", "-S"]),
  nice: new Set(["-n"]),
  ionice: new Set(["-c", "-n", "-p", "-P", "-u"]),
  time: new Set(["-f", "-o"]),
  exec: new Set(["-a"]),
  nohup: new Set(),
  command: new Set(),
  builtin: new Set(),
  nocorrect: new Set(),
  noglob: new Set(),
  stdbuf: new Set(),
};

const WRAPPERS = new Set(["xargs", "find"]);

/** The command's own name from one word: no folder part, no `.exe`, lower case. */
export function wordOf(raw: string): string {
  return raw.replace(/^["']|["']$/g, "").replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").toLowerCase();
}

export function isDeleteWord(raw: string): boolean {
  return DELETE_WORDS.has(wordOf(raw));
}

/** Index of the real command in one command's words (past prefixes, their options and `VAR=value`), or -1. */
export function commandIndex(values: readonly string[]): number {
  let i = 0;
  while (i < values.length) {
    const v = values[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(v)) {
      i++;
      continue;
    }
    const name = wordOf(v);
    const p = Object.hasOwn(PREFIXES, name) ? PREFIXES[name] : undefined;
    if (!p) return i;
    i++;
    while (i < values.length && values[i].startsWith("-") && values[i].length > 1) {
      if (values[i] === "--") {
        i++;
        break;
      }
      i += p.has(values[i]) ? 2 : 1;
    }
  }
  return -1;
}

/** The command word of one command (past prefixes), lower case; "" when none. */
export function realWord(values: readonly string[]): string {
  const i = commandIndex(values);
  return i < 0 ? "" : wordOf(values[i]);
}

/** One command deletes: a delete word as the command, or one handed to `xargs` / `find`. */
export function segmentDeletes(values: readonly string[]): boolean {
  const i = commandIndex(values);
  if (i < 0) return false;
  const w = wordOf(values[i]);
  if (DELETE_WORDS.has(w)) return true;
  return WRAPPERS.has(w) && values.slice(i + 1).some(isDeleteWord);
}

/** Commands whose own `rm` (or a word that happens to be one) deletes nothing in a folder. */
const NOT_A_DELETE = new Set([
  "git", "hg", "svn", "docker", "podman", "nerdctl", "kubectl", "npm", "pnpm", "yarn", "brew",
  "echo", "printf", "man", "which", "where", "type", "whatis", "help", "tldr", "grep", "rg", "cd", "ls",
]);

/**
 * Whether a suggestion for this command must be confirmed. Wider than `segmentDeletes`, on the safe side:
 * a delete word handed to a command we do not know (`timeout 5 rm x`, `bash -c "rm x"`) counts too.
 */
export function mayDelete(values: readonly string[]): boolean {
  if (segmentDeletes(values)) return true;
  if (NOT_A_DELETE.has(realWord(values))) return false;
  return values.slice(1).some((v) => v.split(/\s+/).some(isDeleteWord));
}
