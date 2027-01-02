// issue: FG-041
// issue: FG-042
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

Object.assign(globalThis, {
  ResizeObserver: class {},
  document: { createElement: () => ({ addEventListener() {} }) },
  requestAnimationFrame: () => 1,
});

const { Session } = await import("../src/lib/session.ts");
const { normalize } = await import("../src/lib/settings.ts");
const { BUILT_IN_THEMES } = await import("../src/lib/themes.ts");

const macSettings = JSON.parse(readFileSync(new URL("../src-tauri/src/selftest/v0.5.0/macos/settings.json", import.meta.url), "utf8"));
const { settings } = normalize(macSettings, [], "macos");

async function makeSession() {
  const finished: { command: string; cwd: string; ms: number; code: number; shell: string }[] = [];
  const nothing = () => {};
  const events = {
    changed: nothing,
    exited: nothing,
    openLink: nothing,
    openDiagnostic: nothing,
    confirmPaste: async () => true,
    focused: nothing,
    contextMenu: nothing,
    error: nothing,
    commandFinished: (info: { command: string; cwd: string; ms: number; code: number; shell: string }) => {
      finished.push(info);
    },
  };
  const s = new Session("p1", settings.profiles[0], "/tmp", settings, BUILT_IN_THEMES[0], "macos", events);
  s.term.resize(80, 24);
  s.ptyId = 1;
  return { s, finished };
}

async function feed(s: SessionType, data: string): Promise<void> {
  await new Promise<void>((r) => s.term.write(data, r));
}

// issue: FG-041
test("FG-041 OSC 633;E and OSC 133;C preserve leading spaces and tabs for ignorespace", async () => {
  const { s, finished } = await makeSession();
  await feed(s, "\x1b]133;A\x07$ \x1b]133;B\x07");
  await feed(s, "\x1b]633;E;  export TOKEN=abc\r\n\x07\x1b]133;C\x07ok\r\n\x1b]133;D;0\x07");
  assert.equal(finished.length, 1);
  assert.equal(finished[0].command, "  export TOKEN=abc");

  // Fallback path when OSC 633;E is absent: read prompt input preserving leading tab/space.
  await feed(s, "\x1b]133;A\x07$ \x1b]133;B\x07  secret-cmd  \x1b]133;C\x07ok\r\n\x1b]133;D;0\x07");
  assert.equal(finished.length, 2);
  assert.equal(finished[1].command, "  secret-cmd");

  // xterm.js strips raw C0 tab (0x09) bytes inside OSC strings, so all 4 shell integration scripts
  // map \t to ' '; verify both that space-prefixed OSC 633;E survives xterm.js and that markVsCode
  // itself preserves a literal leading tab if delivered directly.
  (s as unknown as { markVsCode(d: string): boolean }).markVsCode("E;\texport PASS=1\r\n");
  await feed(s, "\x1b]133;C\x07ok\r\n\x1b]133;D;0\x07");
  assert.equal(finished.length, 3);
  assert.equal(finished[2].command, "\texport PASS=1");
});

// issue: FG-042
test("FG-042 active session nonce silently ignores forged/mismatched OSC 133 and 633 marks", async () => {
  const nonce = "0123456789abcdef0123456789abcdef";
  const wrong = "fedcba9876543210fedcba9876543210";
  const { s, finished } = await makeSession();
  s.setOscNonce(nonce);

  // Forged marks without nonce create no block and record no history.
  await feed(s, "\x1b]133;A\x07$ \x1b]133;B\x07");
  assert.equal(s.atPrompt, false);
  await feed(s, "\x1b]633;E;evil\x07\x1b]133;C\x07out\r\n\x1b]133;D;0\x07");
  assert.equal(s.blocks.length, 0);
  assert.equal(finished.length, 0);

  // Mismatched nonce marks are also ignored.
  await feed(s, `\x1b]133;A;ksf=${wrong}\x07$ \x1b]133;B;ksf=${wrong}\x07`);
  assert.equal(s.atPrompt, false);
  await feed(s, `\x1b]633;E;ksf=${wrong};evil\x07\x1b]133;C;ksf=${wrong}\x07out\r\n\x1b]133;D;0;ksf=${wrong}\x07`);
  assert.equal(s.blocks.length, 0);
  assert.equal(finished.length, 0);

  // Forged 633;E cannot poison a subsequent valid 133;C.
  await feed(s, `\x1b]133;A;ksf=${nonce}\x07$ \x1b]133;B;ksf=${nonce}\x07`);
  assert.equal(s.atPrompt, true);
  await feed(s, "\x1b]633;E;evil-poison\x07");
  await feed(s, `\x1b]133;C;ksf=${nonce}\x07out\r\n\x1b]133;D;0;ksf=${nonce}\x07`);
  assert.equal(s.blocks.length, 1);
  assert.equal(finished.length, 1);
  assert.equal(finished[0].command, "");

  // Valid nonce marks succeed, preserve semicolons, and preserve leading spaces (B9 + B11).
  await feed(s, `\x1b]133;A;ksf=${nonce}\x07$ \x1b]133;B;ksf=${nonce}\x07`);
  await feed(s, `\x1b]633;E;ksf=${nonce};  echo a; echo b\x07\x1b]133;C;ksf=${nonce}\x07a\r\nb\r\n\x1b]133;D;0;ksf=${nonce}\x07`);
  assert.equal(s.blocks.length, 2);
  assert.equal(finished.length, 2);
  assert.equal(finished[1].command, "  echo a; echo b");
});
