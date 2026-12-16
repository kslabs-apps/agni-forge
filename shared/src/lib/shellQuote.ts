// Shell-aware quoting of file and folder names for autocomplete and the split-path recovery hint.
// POSIX shells (zsh, bash) get a backslash-escaped form and a double-quoted form; PowerShell and
// cmd get one quoted form (single quotes in PowerShell, double quotes in cmd).

export type ShellKind = "posix" | "powershell" | "cmd";
export type PathForm = "plain" | "escaped" | "quoted";

/** Which quote a quoted insert text uses (`'KS Project'` single, `"KS Project"` double); a `~/` prefix is skipped. */
export function quoteStyleOf(insert: string): "single" | "double" {
  return insert.replace(/^~[\\/]/, "").startsWith("'") ? "single" : "double";
}

/** Maps a Agni Forge profile id (zsh, bash, pwsh, powershell, cmd, git-bash, ...) to its quoting rules. */
export function shellKindForProfile(profileId: string): ShellKind {
  if (profileId === "cmd") return "cmd";
  if (profileId === "pwsh" || profileId === "powershell") return "powershell";
  return "posix";
}

const POSIX_SAFE = /^[A-Za-z0-9_\-.,:+@%/=~]*$/;
const WINDOWS_SAFE = /^[A-Za-z0-9_\-.:+@/\\=~]*$/;

/** True when `path` must be quoted or escaped to reach the shell as one word. */
export function needsQuoting(path: string, shell: ShellKind): boolean {
  return !(shell === "posix" ? POSIX_SAFE : WINDOWS_SAFE).test(path);
}

/** Splits a leading `~/` (or `~\`) so it stays outside quotes and the shell still expands it. */
function splitHome(path: string): [string, string] {
  return /^~[\\/]/.test(path) ? [path.slice(0, 2), path.slice(2)] : ["", path];
}

/** True when a backslash-escaped form can represent `path` (no control characters). */
export function canEscape(path: string): boolean {
  return !/[\u0000-\u001f\u007f]/.test(path);
}

/** Backslash-escapes every special character (zsh, bash). A trailing separator stays unescaped. */
export function escapePosix(path: string): string {
  const [home, rest] = splitHome(path);
  return home + rest.replace(/[^A-Za-z0-9_\-.,:+@%/=~]/g, "\\$&");
}

/**
 * Quotes `path` for `shell`. POSIX: `"KS Project"/` (the trailing separator stays outside the
 * quotes; single quotes when the name has `!`). PowerShell: `'KS Project\'`. cmd: `"KS Project\"`.
 * `quote` picks the quote character a POSIX user already opened.
 */
export function quoteForShell(path: string, shell: ShellKind, quote: "" | '"' | "'" = ""): string {
  const sepAtEnd = /[\\/]$/.test(path) ? path.slice(-1) : "";
  const body = sepAtEnd ? path.slice(0, -1) : path;
  if (shell === "posix") {
    const [home, rest] = splitHome(body);
    const single = quote === "'" || (quote === "" && rest.includes("!"));
    const q = single ? `'${rest.replace(/'/g, "'\\''")}'` : `"${rest.replace(/(["\\$`])/g, "\\$1")}"`;
    return home + q + sepAtEnd;
  }
  if (shell === "powershell") return `'${path.replace(/'/g, "''")}'`;
  return `"${path}"`;
}
