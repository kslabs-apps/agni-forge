// Clickable file:line:col diagnostic parser for terminal output (Rust, TypeScript/Vite,
// Go, Python tracebacks, GCC/Clang, and Windows MSVC paths).

export interface DiagnosticLink {
  /** Raw matched text in the terminal line. */
  raw: string;
  /** 0-based start column (inclusive) and end column (exclusive) in the terminal line. */
  start: number;
  end: number;
  /** Path portion without line/column suffix. */
  path: string;
  line: number;
  col?: number;
}

const PATTERNS: RegExp[] = [
  // Python traceback: File "/path/to/file.py", line 42
  /File "([^"\n]+)", line (\d+)/g,
  // MSVC / TypeScript paren style: C:\dir\file.cpp(42,10), \\wsl.localhost\...\a.rs(12), src/App.tsx(42,10)
  /(?:^|[\s([{"'<>`])((?:[A-Za-z]:\\|\\\\|\/|\.\.?[\\/]|[A-Za-z0-9_@.-]+[\\/])[^\s:()"'<>|`]+?\.[A-Za-z0-9]{1,10})\((\d+)(?:,(\d+))?\)/g,
  // Standard POSIX/relative/Windows/UNC path with :line or :line:col (e.g. src/lib/app.ts:42:10)
  /(?:^|[\s([{"'<>`])((?:[A-Za-z]:\\|\\\\|\/|\.\.?\/|[A-Za-z0-9_@.-]+\/)[^\s:()"'<>|`]+?\.[A-Za-z0-9]{1,10}):(\d+)(?::(\d+))?/g,
];

/** Extracts all file:line[:col] links from a single terminal output line. */
export function extractDiagnosticLinks(line: string): DiagnosticLink[] {
  const found: DiagnosticLink[] = [];
  const seen = new Set<string>();

  for (let pi = 0; pi < PATTERNS.length; pi++) {
    const re = new RegExp(PATTERNS[pi].source, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      const path = m[1];
      if (!path || /^https?:\/\//i.test(path)) continue;
      const lineNum = Number(m[2]);
      if (!Number.isFinite(lineNum) || lineNum <= 0) continue;
      const colNum = m[3] ? Number(m[3]) : undefined;
      // For pattern 2, m[0] may begin with a delimiter character; locate the actual path start.
      const offsetInMatch = m[0].indexOf(path);
      const start = m.index + Math.max(0, offsetInMatch);
      const end = m.index + m[0].length;
      const key = `${start}:${end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({
        raw: line.slice(start, end),
        start,
        end,
        path,
        line: lineNum,
        col: colNum && Number.isFinite(colNum) ? colNum : undefined,
      });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** Returns true if a terminal output line contains at least one file:line[:col] diagnostic. */
export function hasDiagnosticLink(line: string): boolean {
  return extractDiagnosticLinks(line).length > 0;
}

/** Resolves a diagnostic path against the command block's CWD. */
export function resolveDiagnosticPath(cwd: string, candidate: string): string {
  if (/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(candidate)) return candidate;
  if (!cwd) return candidate;
  const sep = cwd.includes("\\") ? "\\" : "/";
  const cleanCwd = cwd.replace(/[\\/]+$/, "");
  const cleanCand = candidate.replace(/^\.[\\/]/, "");
  return `${cleanCwd}${sep}${sep === "\\" ? cleanCand.replace(/\//g, "\\") : cleanCand}`;
}
