// issue: FG-043
// issue: FG-044
// issue: FG-045
// issue: FG-046
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import type { Session as SessionType } from "../src/lib/session.ts";

registerHooks({
  resolve(specifier, context, next) {
    if (!specifier.startsWith("@xterm/")) return next(specifier, context);
    const name = specifier.split("/")[1];
    return next(new URL(`../node_modules/@xterm/${name}/lib/${name}.mjs`, import.meta.url).href, context);
  },
});

const ipcCalls: { cmd: string; args: Record<string, unknown> }[] = [];
const callbacks = new Map<number, (data: unknown) => void>();
let nextCallbackId = 1;
let spawnHandler: ((args: Record<string, unknown>, channelCb: (m: unknown) => void) => Promise<{ id: number; nonce: string | null }>) | null = null;

Object.assign(globalThis, {
  window: globalThis,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  document: {
    createElement: () => ({
      className: "",
      addEventListener() {},
      remove() {},
      querySelector: () => null,
    }),
  },
  requestAnimationFrame: () => 1,
  cancelAnimationFrame: () => {},
  __TAURI_INTERNALS__: {
    transformCallback(fn: (data: unknown) => void) {
      const id = nextCallbackId++;
      callbacks.set(id, fn);
      return id;
    },
    unregisterCallback(id: number) {
      callbacks.delete(id);
    },
    async invoke(cmd: string, args: Record<string, unknown> = {}) {
      ipcCalls.push({ cmd, args });
      if (cmd === "pty_spawn" && spawnHandler) {
        const ch = args.output as { id?: number; __TAURI_CHANNEL_MARKER__?: boolean } | undefined;
        const send = (m: unknown) => {
          if (ch && typeof ch.id === "number") {
            callbacks.get(ch.id)?.({ message: m, index: 0 });
          } else if (typeof (ch as { onmessage?: (v: unknown) => void })?.onmessage === "function") {
            (ch as { onmessage: (v: unknown) => void }).onmessage(m);
          }
        };
        return spawnHandler(args, send);
      }
      if (cmd === "pty_write" || cmd === "pty_kill" || cmd === "pty_ack" || cmd === "pty_resize") {
        return undefined;
      }
      return undefined;
    },
  },
});

const sessionMod = await import("../src/lib/session.ts");
const { Session } = sessionMod;
const { normalize } = await import("../src/lib/settings.ts");
const { BUILT_IN_THEMES } = await import("../src/lib/themes.ts");

const macSettings = JSON.parse(readFileSync(new URL("../src-tauri/src/selftest/v0.5.0/macos/settings.json", import.meta.url), "utf8"));
const { settings } = normalize(macSettings, [], "macos");

function resetIpc() {
  ipcCalls.length = 0;
  spawnHandler = null;
}

function makeSession() {
  const userInputs: string[] = [];
  const errors: unknown[] = [];
  let changedCount = 0;
  const nothing = () => {};
  const events = {
    changed: () => {
      changedCount++;
    },
    exited: nothing,
    openLink: nothing,
    openDiagnostic: nothing,
    confirmPaste: async () => true,
    focused: nothing,
    contextMenu: nothing,
    error: (e: unknown) => {
      errors.push(e);
    },
    commandFinished: nothing,
    userInput: (data: string) => {
      userInputs.push(data);
    },
  };
  const s = new Session("p1", settings.profiles[0], "/tmp", settings, BUILT_IN_THEMES[0], "macos", events);
  s.term.resize(80, 24);
  return { s, userInputs, errors, getChanged: () => changedCount };
}

async function feed(s: SessionType, data: string): Promise<void> {
  await new Promise<void>((r) => s.term.write(data, r));
}

// issue: FG-043
test("FG-043 Session.hasRunningCommand reflects prompt, output, active block, and exit state", async () => {
  resetIpc();
  const { s } = makeSession();
  assert.equal((s as unknown as { hasRunningCommand: boolean }).hasRunningCommand, false, "fresh session before output");

  // Output without prompt mark counts as running (!exited && !atPrompt && hasOutput).
  s.hasOutput = true;
  assert.equal((s as unknown as { hasRunningCommand: boolean }).hasRunningCommand, true, "output without prompt mark");

  // At prompt with no active block is idle.
  await feed(s, "\x1b]133;A\x07$ \x1b]133;B\x07");
  assert.equal(s.atPrompt, true);
  assert.equal((s as unknown as { hasRunningCommand: boolean }).hasRunningCommand, false, "idle at prompt");

  // Command started (OSC 133;C): active block running.
  await feed(s, "\x1b]633;E;sleep 10\x07\x1b]133;C\x07");
  assert.equal(s.atPrompt, false);
  assert.equal((s as unknown as { hasRunningCommand: boolean }).hasRunningCommand, true, "command running");

  // Command finished and back at prompt: idle again.
  await feed(s, "done\r\n\x1b]133;D;0\x07\x1b]133;A\x07$ \x1b]133;B\x07");
  assert.equal((s as unknown as { hasRunningCommand: boolean }).hasRunningCommand, false, "back at prompt");

  // Exited session never counts as running.
  s.hasOutput = true;
  s.atPrompt = false;
  s.exited = true;
  assert.equal((s as unknown as { hasRunningCommand: boolean }).hasRunningCommand, false, "exited session");
});

// issue: FG-043
test("FG-043 loadNamedWorkspace confirms running commands before disposing sessions", () => {
  const appSrc = readFileSync(new URL("../src/lib/app.ts", import.meta.url), "utf8");
  const m = appSrc.match(/async loadNamedWorkspace\(ws: SavedWorkspace\): Promise<boolean> \{[\s\S]*?\n  \}/);
  assert.ok(m, "loadNamedWorkspace must be async and return Promise<boolean>");
  const body = m[0];
  const confirmIdx = body.indexOf("await this.confirmClose(");
  const disposeIdx = body.indexOf(".dispose()");
  assert.ok(confirmIdx >= 0 && confirmIdx < disposeIdx, "confirmClose must be awaited before disposing sessions");
  assert.match(body, /confirmClose\([^,]+,\s*true\)/, "loadNamedWorkspace must opt into frontend running-command check");
  assert.match(appSrc, /includeFrontendState && sessions\.some\(\(s\) => s\.hasRunningCommand\)/, "confirmClose must inspect session.hasRunningCommand");
});

// issue: FG-044
test("FG-044 writePtyOutput acknowledges rendered byte count via pty_ack", async () => {
  resetIpc();
  const { s } = makeSession();
  s.ptyId = 42;
  const payload = new TextEncoder().encode("hello flow control\r\n");
  (s as unknown as { writePtyOutput(b: Uint8Array): void }).writePtyOutput(payload);
  await feed(s, "");
  const acks = ipcCalls.filter((c) => c.cmd === "pty_ack");
  assert.equal(acks.length, 1, "expected exactly one pty_ack after term.write completes");
  assert.deepEqual(acks[0].args, { id: 42, bytes: payload.byteLength });
});

// issue: FG-045
test("FG-045 synthetic terminal query responses are sent to own PTY but never broadcast", () => {
  resetIpc();
  const isQuery = (sessionMod as unknown as { isTerminalQueryResponse?: (d: string) => boolean }).isTerminalQueryResponse;
  assert.equal(typeof isQuery, "function", "isTerminalQueryResponse must be exported");
  for (const resp of [
    "\x1b[?1;2c",
    "\x1b[?62;22c",
    "\x1b[>0;276;0c",
    "\x1b[=0c",
    "\x1b[24;80R",
    "\x1b[?1;1R",
    "\x1b[0n",
    "\x1b]10;rgb:ffff/ffff/ffff\x07",
    "\x1b]11;rgb:1e1e/1e1e/2e2e\x1b\\",
    "\x1b]4;12;rgb:1234/5678/9abc\x07",
  ]) {
    assert.equal(isQuery!(resp), true, `expected query response: ${JSON.stringify(resp)}`);
  }
  for (const typed of ["ls -la\r", "a", "\x03", "\x1b[A", "\x1b[1;5D", "\x1b]", "\x1bR", "\x1b[200~hi\x1b[201~"]) {
    assert.equal(isQuery!(typed), false, `expected normal user input: ${JSON.stringify(typed)}`);
  }

  const { s, userInputs } = makeSession();
  s.ptyId = 7;
  // Fire xterm's onData emitter directly as xterm does for both keyboard and query replies.
  const core = (s.term as unknown as { _core: { _onData: { fire(d: string): void } } })._core;
  core._onData.fire("\x1b[?1;2c");
  core._onData.fire("\x1b[12;34R");
  core._onData.fire("\x1b]11;rgb:0000/0000/0000\x07");
  core._onData.fire("echo hi\r");

  const writes = ipcCalls.filter((c) => c.cmd === "pty_write").map((c) => c.args.data);
  assert.deepEqual(writes, ["\x1b[?1;2c", "\x1b[12;34R", "\x1b]11;rgb:0000/0000/0000\x07", "echo hi\r"]);
  assert.deepEqual(userInputs, ["echo hi\r"]);
});

// issue: FG-046
test("FG-046 dispose during in-flight api.spawn kills the spawned PTY without attaching handlers", async () => {
  resetIpc();
  let resolveSpawn!: (r: { id: number; nonce: string | null }) => void;
  let sendEarly!: (m: unknown) => void;
  let markStarted!: () => void;
  const spawnStarted = new Promise<void>((r) => (markStarted = r));
  spawnHandler = (_args, send) => {
    sendEarly = send;
    markStarted();
    return new Promise((resolve) => {
      resolveSpawn = resolve;
    });
  };
  const { s, errors, getChanged } = makeSession();
  const startPromise = (s as unknown as { start(): Promise<void> }).start();
  await spawnStarted;
  assert.equal(ipcCalls.filter((c) => c.cmd === "pty_spawn").length, 1);

  // Dispose before spawn resolves, and simulate late chunk arriving before/after resolve.
  s.dispose();
  sendEarly?.(new TextEncoder().encode("late output"));
  resolveSpawn({ id: 99, nonce: "deadbeef" });
  await startPromise;

  const kills = ipcCalls.filter((c) => c.cmd === "pty_kill");
  assert.equal(kills.length, 1, "spawned PTY must be killed immediately when session was disposed mid-spawn");
  assert.deepEqual(kills[0].args, { id: 99 });
  assert.equal(s.ptyId, null, "disposed session must not adopt spawned ptyId");
  assert.equal(getChanged(), 0, "disposed session must not emit changed()");
  assert.equal(errors.length, 0, "disposed session must not report errors");
});

// issue: FG-046
test("FG-046 dispose during rejected api.spawn suppresses error callback", async () => {
  resetIpc();
  let rejectSpawn!: (e: unknown) => void;
  let markStarted!: () => void;
  const spawnStarted = new Promise<void>((r) => (markStarted = r));
  spawnHandler = () => {
    markStarted();
    return new Promise((_resolve, reject) => {
      rejectSpawn = reject;
    });
  };
  const { s, errors } = makeSession();
  const startPromise = (s as unknown as { start(): Promise<void> }).start();
  await spawnStarted;
  s.dispose();
  rejectSpawn(new Error("spawn cancelled"));
  await startPromise;
  assert.equal(errors.length, 0);
});
