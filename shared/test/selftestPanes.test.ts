// The self-test's "is this shell ready" on the app's own Session and the real xterm.js parser, fed with
// what a ConPTY sends for each shell. Windows text and wrapping as in the log of the failed run on
// windows-2025 (cmd.exe in a pane of 33 columns); the control sequences are ConPTY's usual start.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import type { Session as SessionType } from "../src/lib/session.ts";

// Node takes xterm.js's CommonJS file, the app its module; and the Session needs an element to live in.
registerHooks({
  resolve(specifier, context, next) {
    if (!specifier.startsWith("@xterm/")) return next(specifier, context);
    const name = specifier.split("/")[1];
    return next(new URL(`../node_modules/@xterm/${name}/lib/${name}.mjs`, import.meta.url).href, context);
  },
});
Object.assign(globalThis, {
  ResizeObserver: class {},
  document: { createElement: () => ({ addEventListener() {} }) },
  requestAnimationFrame: () => 1,
});
const { Session } = await import("../src/lib/session.ts");
const { normalize } = await import("../src/lib/settings.ts");
const { BUILT_IN_THEMES } = await import("../src/lib/themes.ts");
const { describePane, marksPrompt, paneState, shellReady } = await import("../src/lib/selftestPanes.ts");

const old = JSON.parse(readFileSync(new URL("../src-tauri/src/selftest/v0.5.0/windows/settings.json", import.meta.url), "utf8"));
const { settings } = normalize(old, [], "windows");
const HOME = "C:\\Users\\runneradmin\\AppData\\Local\\Temp\\ks-selftest-ks-forge-8d0e343efd8ed7fa\\home";
const SRC = `${HOME}\\My Project\\src`;

/** A pane of `profile` in `cwd`, as 0.5.0's session restores it, with a started shell that has printed `bytes`. */
async function pane(profile: string, cwd: string, cols: number, ...bytes: string[]): Promise<SessionType> {
  const nothing = () => {};
  const events = { changed: nothing, exited: nothing, commandFinished: nothing, error: nothing } as never;
  const s = new Session("p1", settings.profiles.find((p) => p.id === profile)!, cwd, settings, BUILT_IN_THEMES[0], "windows", events);
  s.term.resize(cols, 30);
  s.ptyId = 2;
  for (const b of bytes) {
    s.hasOutput = true;
    await new Promise<void>((r) => s.term.write(new TextEncoder().encode(b), r));
  }
  return s;
}

const START = "\x1b[6n\x1b[?9001h\x1b[?1004h\x1b[?25l\x1b[2J\x1b[m\x1b[H";
const BANNER = "Microsoft Windows [Version 10.0.26100.33828]\r\n(c) Microsoft Corporation. All rights reserved.";
const CMD = `${START}${BANNER}\x1b]0;C:\\Windows\\System32\\cmd.exe\x07\x1b[?25h\r\n\r\n`;

// issue: FG-030
test("FG-030 a restored Command Prompt never marks its prompt, and is ready when the prompt shows and nothing runs", async () => {
  for (const cols of [33, 48, 120]) {
    const s = await pane("cmd", SRC, cols, CMD, `${SRC}>`);
    assert.equal(s.atPrompt, false, "what the step waited for, forever");
    assert.equal(shellReady(paneState(s, false)), true, `${cols} columns`);
    assert.equal(shellReady(paneState(s, true)), false, "a program runs in it");
    assert.equal(shellReady(paneState(s, null)), false, "not known whether one runs");
  }
});

// issue: FG-030
test("FG-030 a Command Prompt is not ready before its prompt, while a command runs, or after it ended", async () => {
  assert.equal(shellReady(paneState(await pane("cmd", SRC, 33), false)), false, "nothing printed");
  const s = await pane("cmd", SRC, 33, CMD);
  assert.equal(shellReady(paneState(s, false)), false, "only the banner");
  await new Promise<void>((r) => s.term.write(`${SRC}>`, r));
  assert.equal(shellReady(paneState(s, false)), true);
  await new Promise<void>((r) => s.term.write('cmd /c "ping -n 8 127.0.0.1 > NUL"\r\n', r));
  assert.equal(shellReady(paneState(s, false)), false, "its line was typed, the next prompt is not there");
  await new Promise<void>((r) => s.term.write(`\r\n${SRC}>`, r));
  assert.equal(shellReady(paneState(s, false)), true, "the next prompt");
  s.exited = true;
  assert.equal(shellReady(paneState(s, false)), false, "the shell ended");
  const other = await pane("cmd", SRC, 33, CMD, "C:\\Windows\\System32>");
  assert.equal(shellReady(paneState(other, false)), false, "it started in another folder");
});

// issue: FG-030
test("FG-030 a narrow pane may break the prompt at the blank in a folder's name", async () => {
  const at = SRC.indexOf(" ");
  const s = await pane("cmd", SRC, at, CMD, `${SRC}>`);
  assert.equal(shellReady(paneState(s, false)), true);
  // ConPTY may also place each row itself instead of letting the terminal wrap.
  const t = await pane("cmd", SRC, 60, CMD, `${SRC.slice(0, 60)}\r\n${SRC.slice(60)}>`);
  assert.equal(shellReady(paneState(t, false)), true);
});

// issue: FG-030
test("FG-030 PowerShell still has to mark its prompt: its text alone is not enough", async () => {
  const cwd = `${HOME}\\My Project`;
  const s = await pane("powershell", cwd, 50, START, `PS ${cwd}> `);
  assert.equal(shellReady(paneState(s, false)), false);
  // What integration/ksforge.ps1 prints around it.
  await new Promise<void>((r) => s.term.write(`\r\x1b]7;file://RUNNERVM/${cwd.replaceAll("\\", "/")}\x07\x1b]133;A\x07PS ${cwd}> \x1b]133;B\x07`, r));
  assert.equal(s.cwd, cwd);
  assert.equal(shellReady(paneState(s, false)), true);
  await new Promise<void>((r) => s.term.write("\x1b]633;E;ping\x07\x1b]133;C\x07", r));
  assert.equal(shellReady(paneState(s, false)), false, "a command started");
});

test("a failure names each pane's state", async () => {
  const s = await pane("cmd", SRC, 33, CMD, `${SRC}>`);
  assert.equal(describePane(paneState(s, true)), 'cmd: NOT ready pty=2 exited=false output=true no prompt marks busy=true 33x30 "43efd8ed7fa\\home\\My Project\\src>"');
  assert.match(describePane(paneState(await pane("powershell", HOME, 80), null)), /^powershell: NOT ready pty=2 exited=false output=false atPrompt=false busy=\? 80x30 ""$/);
});

test("the shells that mark their prompt are the ones Rust gives the integration", () => {
  const rust = readFileSync(new URL("../src-tauri/src/integration.rs", import.meta.url), "utf8");
  const body = /pub fn shell_of[\s\S]*?\n\}/.exec(rust)![0];
  const known = [...body.matchAll(/"([a-z]+)"(?= \||\s*=>)/g)].map((m) => m[1]);
  assert.deepEqual(known.toSorted(), ["bash", "fish", "powershell", "pwsh", "zsh"]);
  for (const k of known) assert.equal(marksPrompt(`C:\\x\\${k}.exe`, true), true, k);
  assert.equal(marksPrompt("/bin/zsh", true), true);
  assert.equal(marksPrompt("/bin/zsh", false), false, "switched off in the profile");
  assert.equal(marksPrompt("C:\\Windows\\System32\\cmd.exe", true), false);
});

// issue: FG-034
test("FG-034 the row sent after a line that fills its row keeps the next prompt's redraws in place", async () => {
  // As Windows PowerShell 5.1 sends it: the next prompt on the console's row 4, then a line drawn in two goes.
  const prompt = "\x1b]133;A\x07PS C:\\a> \x1b]133;B\x07";
  const line = "Remove-Item 'KS Trash'";
  const run = async (up: string, back: string) => {
    const s = await pane("powershell", "C:\\a", 20, START, prompt, "echo 123456", `\r\n${up}\x1b]633;E;echo 123456\x07${back}\x1b]133;C\x07123456\r\n`, prompt);
    await new Promise<void>((r) => s.term.write(`Remove-It\x1b[4;10H${line}`, r));
    return s.getPromptInput();
  };
  assert.equal(await run("\x1b[1;3H", "\x1b[3;1H"), line);
  assert.notEqual(await run("", ""), line, "what the console sends on its own: drawn twice");
});

// issue: FG-035
test("FG-035 a pane that changes size while its shell starts tells the shell its new size", async () => {
  const s = await pane("powershell", HOME, 34);
  const calls: [string, Record<string, unknown>][] = [];
  const g = globalThis as Record<string, unknown>;
  g.window = { __TAURI_INTERNALS__: {
    transformCallback: () => 1,
    invoke: async (cmd: string, args: Record<string, unknown>) => {
      calls.push([cmd, args]);
      if (cmd === "pty_spawn") {
        s.term.resize(16, 14);
        return { id: 7, nonce: null };
      }
      return 7;
    },
  } };
  const inner = s as unknown as { host: unknown; fit: unknown; start(): Promise<void>; fitNow(): void };
  inner.host = { clientWidth: 100, clientHeight: 100 };
  inner.fit = { fit() {} };
  s.ptyId = null;
  await inner.start();
  inner.fitNow();
  const sizes = calls.filter(([c]) => c === "pty_resize").map(([, a]) => a);
  assert.deepEqual(sizes, [{ id: 7, cols: 16, rows: 14 }], "once, with the size it has now");
  assert.equal((calls.find(([c]) => c === "pty_spawn")![1].spec as { cols: number }).cols, 34);
});
