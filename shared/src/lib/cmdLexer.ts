// Command-line lexer up to the terminal cursor: handles pipes (`|`, `&&`, `||`, `;`),
// env assignments (`FOO=bar`), `sudo`, quotes, and `--flag=value` tokens so the
// autocomplete engine knows whether the user is typing a command, subcommand, flag or arg.

export type CursorSlot = "command" | "subcommand" | "flag" | "flagValue" | "arg";

export interface CommandContext {
  /** Full raw input from prompt start to cursor. */
  line: string;
  /** Segment of the command after the last `|`, `&&`, `||`, or `;`. */
  segment: string;
  /** Primary executable name (e.g. "git", "cargo", "npm"), or "" if still typing it. */
  command: string;
  /** Subcommands before the current token (e.g. ["remote"] for `git remote add`). */
  subcommands: string[];
  /** Flags already present in the current command segment. */
  usedFlags: string[];
  /** Preceding flag when cursor is in `flagValue` position (e.g. "-p" or "--branch"). */
  prevFlag: string;
  /** The partial token currently being typed (may be "" right after a trailing space). */
  currentToken: string;
  /** Character length of `currentToken` in raw input (for safe PTY replacement). */
  rawTokenLength: number;
  /** The current token exactly as typed (quotes and backslashes included). */
  rawToken: string;
  /** Quote character still open at the cursor inside the current token, or "". */
  openQuote: "" | '"' | "'";
  /** Whether the cursor sits right after whitespace (starting a new token). */
  afterSpace: boolean;
  slot: CursorSlot;
}

/** Splits `line` at the last shell chain operator (`|`, `&&`, `||`, `;`) outside quotes. */
function lastSegment(line: string): string {
  let quote: string | null = null;
  let splitAt = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
    } else if (c === ";" || c === "|") {
      splitAt = i + 1;
    } else if (c === "&" && line[i + 1] === "&") {
      splitAt = i + 2;
      i++;
    }
  }
  return line.slice(splitAt);
}

interface RawToken {
  value: string;
  rawLen: number;
  raw: string;
  openQuote: "" | '"' | "'";
}

/** Characters a backslash escapes outside quotes (Windows paths such as `C:\Users` are left alone). */
const ESCAPABLE = /[\s"'()&;|<>$`#!*?[\]{}~]/;

function tokenizeSegment(seg: string, backslashEscapes: boolean): { tokens: RawToken[]; afterSpace: boolean } {
  const tokens: RawToken[] = [];
  let cur = "";
  let rawLen = 0;
  let rawStart = 0;
  let quote: string | null = null;
  let inTok = false;
  let afterSpace = false;
  const push = (end: number) => {
    tokens.push({ value: cur, rawLen, raw: seg.slice(rawStart, end), openQuote: (quote ?? "") as RawToken["openQuote"] });
  };
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (!quote && !/\s/.test(c)) afterSpace = false;
    if (quote) {
      rawLen++;
      if (c === quote) quote = null;
      else if (backslashEscapes && c === "\\" && quote === '"' && i + 1 < seg.length) {
        cur += seg[++i];
        rawLen++;
      } else cur += c;
    } else if (c === "'" || c === '"') {
      if (!inTok) rawStart = i;
      quote = c;
      inTok = true;
      rawLen++;
    } else if (/\s/.test(c)) {
      if (inTok) {
        push(i);
        cur = "";
        rawLen = 0;
        inTok = false;
      }
      afterSpace = true;
    } else if (backslashEscapes && c === "\\" && i + 1 < seg.length && ESCAPABLE.test(seg[i + 1])) {
      if (!inTok) rawStart = i;
      cur += seg[++i];
      rawLen += 2;
      inTok = true;
    } else {
      if (!inTok) rawStart = i;
      cur += c;
      rawLen++;
      inTok = true;
    }
  }
  if (inTok) push(seg.length);
  return { tokens, afterSpace: seg.length > 0 && afterSpace && !quote };
}

/** Parses `line` (prompt input up to cursor) into a structured `CommandContext`. */
export function parseCommandContext(line: string, shell: "posix" | "powershell" | "cmd" = "posix"): CommandContext {
  const segment = lastSegment(line);
  const { tokens, afterSpace } = tokenizeSegment(segment, shell === "posix");

  // Strip leading `VAR=val` assignments and `sudo` / `env` wrappers.
  let idx = 0;
  while (idx < tokens.length) {
    const v = tokens[idx].value;
    const isLastTyping = !afterSpace && idx === tokens.length - 1;
    if (isLastTyping) break;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(v) || v === "sudo" || v === "env" || v === "time" || v === "npx") {
      idx++;
      continue;
    }
    break;
  }

  const rest = tokens.slice(idx);
  const EMPTY_TOKEN: RawToken = { value: "", rawLen: 0, raw: "", openQuote: "" };
  const current = afterSpace ? EMPTY_TOKEN : (rest[rest.length - 1] ?? EMPTY_TOKEN);
  const before = afterSpace ? rest : rest.slice(0, -1);

  if (before.length === 0) {
    return {
      line,
      segment,
      command: "",
      subcommands: [],
      usedFlags: [],
      prevFlag: "",
      currentToken: current.value,
      rawTokenLength: current.rawLen,
      rawToken: current.raw,
      openQuote: current.openQuote,
      afterSpace,
      slot: "command",
    };
  }

  const command = before[0].value.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "");
  const argsBefore = before.slice(1).map((t) => t.value);
  const usedFlags: string[] = [];
  const subcommands: string[] = [];
  for (const a of argsBefore) {
    if (a.startsWith("-")) usedFlags.push(a.split("=")[0]);
    else if (usedFlags.length === 0 && subcommands.length < 2 && /^[A-Za-z0-9_-]+$/.test(a)) subcommands.push(a);
  }

  const prev = argsBefore[argsBefore.length - 1] ?? "";
  let slot: CursorSlot = "arg";
  let prevFlag = "";
  if (current.value.startsWith("-")) {
    slot = "flag";
  } else if (prev.startsWith("-") && !prev.includes("=")) {
    slot = "flagValue";
    prevFlag = prev;
  } else if (subcommands.length === 0 && usedFlags.length === 0) {
    slot = "subcommand";
  }

  return {
    line,
    segment,
    command,
    subcommands,
    usedFlags,
    prevFlag,
    currentToken: current.value,
    rawTokenLength: current.rawLen,
    rawToken: current.raw,
    openQuote: current.openQuote,
    afterSpace,
    slot,
  };
}
