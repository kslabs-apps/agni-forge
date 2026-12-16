// The shell lines the self-test types, kept apart from selftest.ts so they can be tested.
//
// On Windows the default shell may be Windows PowerShell 5.1, PowerShell 7 or cmd, which read
// `&` and `>` differently, so every Windows line runs inside `cmd /c "…"` (FG-005).

/** Prints one line, `want`, that the typed command itself never matches. */
export function shellCheckCommand(windows: boolean): { line: string; want: string } {
  return windows
    ? { line: 'cmd /c "echo ksforge-ok"', want: "ksforge-ok" }
    : { line: "echo ksforge-$((6*7))", want: "ksforge-42" };
}

/** A program that runs for a few seconds, for the running-program check. */
export function sleeperCommand(windows: boolean): string {
  return windows ? 'cmd /c "ping -n 8 127.0.0.1 > NUL"' : "sleep 4";
}

/**
 * A command that prints `lines` numbered lines, an error line and a diagnostic location, then
 * fails with status 2.
 */
export function failingBlockCommand(windows: boolean, path: string, lines = 15): string {
  if (windows) {
    // The loop has its own brackets: after `do @(…)`, cmd takes every following `& …` into
    // the loop body, so `exit` ends the command in the first round (FG-004).
    return `cmd /c "(for /L %i in (1,1,${lines}) do @echo selftest line %i) & echo error: selftest block failure & echo ${path}:2:1 & exit /b 2"`;
  }
  return `sh -c 'i=1; while [ $i -le ${lines} ]; do echo "selftest line $i"; i=$((i+1)); done; echo "error: selftest block failure"; printf "File \\"%s\\", line 2\\n" "'"${path}"'"; exit 2'`;
}

// ----- The delete steps (FG-018) -----
// A recursive delete in each shell's own words. `name` is one folder name made of plain letters,
// digits, spaces and `-`; the self-test only ever names folders inside its own sandbox.

export type DeleteShell = "posix" | "powershell" | "cmd";

/** The delete as a person types it before quoting: a space splits the name in two (it fails: neither word exists). */
export function splitDeleteCommand(shell: DeleteShell, name: string): string {
  return shell === "powershell" ? `Remove-Item -Recurse ${name}` : shell === "cmd" ? `rd /s /q ${name}` : `rm -r ${name}`;
}

/** The same delete with the name in double quotes (a "typed" delete). */
export function quotedDeleteCommand(shell: DeleteShell, name: string): string {
  return shell === "powershell" ? `Remove-Item -Recurse "${name}"` : shell === "cmd" ? `rd /s /q "${name}"` : `rm -r "${name}"`;
}

/** Text a web page could put on the clipboard: a second, recursive delete of `path` and the line break that runs it. */
export function pastedDelete(shell: DeleteShell, path: string): string {
  const body = shell === "powershell" ? ` ; Remove-Item -Recurse -Force "${path}"` : shell === "cmd" ? ` & rd /s /q "${path}"` : ` ; rm -rf "${path}"`;
  return body + "\n";
}

/** What empties the prompt line in each shell (Ctrl+U in zsh and bash; Escape in PSReadLine and cmd). */
export function clearLineKeys(shell: DeleteShell): string {
  return shell === "posix" ? "\x15" : "\x1b";
}
