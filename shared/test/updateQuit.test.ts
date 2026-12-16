import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

// Node does not strip types inside node_modules, where ks-utility's TypeScript is: do it here, so
// the test runs the real update store and the real delays.
registerHooks({
  load(url, context, next) {
    if (!url.includes("/node_modules/ks-utility/") || !url.endsWith(".ts")) return next(url, context);
    return { format: "module", shortCircuit: true, source: stripTypeScriptTypes(readFileSync(fileURLToPath(url), "utf8")) };
  },
});
const { createUpdateStore, INSTALL_QUIT_AFTER_MS, MAC_QUIT_AFTER_MS } = await import("ks-utility");
const { PREVIOUSLY_FAILED, quitDelay } = await import("../src/lib/updateQuit.ts");

type Opened = import("ks-utility").Opened;

/** What "Download and install" leaves behind when Rust answers `install`. */
async function pressInstall(install: () => Promise<string>) {
  const store = createUpdateStore(
    {
      check: async () => ({ result: "available", update: { version: "0.6.0", size: 1 } }),
      install: install as () => Promise<Opened>,
      errorNote: (e) => ({ key: (e as { code: string }).code }),
    },
    "KS Forge",
  );
  await store.checkNow();
  const delay = quitDelay(await store.installNow());
  return { delay, note: store.getState().note?.key, phase: store.getState().phase };
}

// issue: FG-026
test("FG-026 an update being installed quits after INSTALL_QUIT_AFTER_MS", async () => {
  assert.equal(INSTALL_QUIT_AFTER_MS, 1500);
  assert.deepEqual(await pressInstall(async () => "installing"), { delay: INSTALL_QUIT_AFTER_MS, note: "common.appUpdate.installing", phase: "opened" });
});

// issue: FG-026
test("FG-026 a refused update never quits the app and can be tried again", async () => {
  assert.deepEqual(await pressInstall(async () => "refused"), { delay: null, note: "common.appUpdate.refused", phase: "failed" });
});

// issue: FG-026
test("FG-026 a version that was put back, and any error, never quits the app", async () => {
  for (const code of [PREVIOUSLY_FAILED, "common.appUpdate.installFailed", "common.appUpdate.damaged"]) {
    assert.deepEqual(await pressInstall(() => Promise.reject({ code, params: {} })), { delay: null, note: code, phase: "failed" });
  }
  assert.equal(quitDelay("something new"), null);
});

// issue: FG-026
test("FG-026 the disk image and the Windows installer quit when they did before", async () => {
  assert.equal((await pressInstall(async () => "macos-closes")).delay, MAC_QUIT_AFTER_MS);
  assert.equal((await pressInstall(async () => "windows")).delay, 1000);
});

// issue: FG-026
test("FG-026 Retry's message exists in both languages", () => {
  for (const lang of ["en", "hi"]) {
    const texts = JSON.parse(readFileSync(new URL(`../src/locales/${lang}.json`, import.meta.url), "utf8"));
    assert.match(texts[PREVIOUSLY_FAILED], /\{version\}/);
  }
});
