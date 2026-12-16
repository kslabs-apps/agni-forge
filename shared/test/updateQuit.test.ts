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
const { downloadThenInstall, mayQuit, NOT_INSTALLED, PREVIOUSLY_FAILED, quitDelay } = await import("../src/lib/updateQuit.ts");

type Opened = import("ks-utility").Opened;

/** What "Download and install" leaves behind when Rust answers `install`. */
async function pressInstall(install: () => Promise<string>) {
  const store = createUpdateStore(
    {
      check: async () => ({ result: "available", update: { version: "0.6.0", size: 1 } }),
      install: install as () => Promise<Opened>,
      errorNote: (e) => ({ key: (e as { code: string }).code }),
    },
    "Agni Forge",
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

/** "Download and install" as `App.installUpdate` runs it, with what it did in order. `running`: what each look at the terminals finds; "failed": the look itself fails. */
async function pressWithTerminals(running: (boolean | "failed")[], answers: boolean[]) {
  const did: string[] = [];
  const steps = {
    busy: async () => {
      did.push("look");
      const found = running.shift()!;
      if (found === "failed") throw new Error("pty_busy_any failed");
      return found;
    },
    ask: async () => (did.push("ask"), answers.shift()!),
    download: async () => void did.push("download"),
    install: async () => (did.push("install"), "installing"),
  };
  if (!(await mayQuit(steps))) return { did, delay: null, note: undefined };
  const { delay, note } = await pressInstall(() => downloadThenInstall(steps));
  return { did, delay, note };
}

// issue: FG-028
test("FG-028 with every terminal idle the update goes straight on", async () => {
  assert.deepEqual(await pressWithTerminals([false, false], []), { did: ["look", "download", "look", "install"], delay: INSTALL_QUIT_AFTER_MS, note: "common.appUpdate.installing" });
});

// issue: FG-028
test("FG-028 a running command asks before the download, and Cancel changes nothing", async () => {
  assert.deepEqual(await pressWithTerminals([true], [false]), { did: ["look", "ask"], delay: null, note: undefined });
});

// issue: FG-028
test("FG-028 'Quit & update anyway' goes on, and is asked again while the command still runs", async () => {
  assert.deepEqual((await pressWithTerminals([true, false], [true])).did, ["look", "ask", "download", "look", "install"]);
  assert.deepEqual((await pressWithTerminals([true, true], [true, true])).did, ["look", "ask", "download", "look", "ask", "install"]);
});

// issue: FG-028
test("FG-028 a command started during the download asks; Cancel then installs nothing, keeps the app open and says so", async () => {
  assert.deepEqual(await pressWithTerminals([false, true], [false]), { did: ["look", "download", "look", "ask"], delay: null, note: NOT_INSTALLED });
});

// issue: FG-028
test("FG-028 a look that fails counts as a running command, before and after the download", async () => {
  assert.deepEqual(await pressWithTerminals(["failed"], [false]), { did: ["look", "ask"], delay: null, note: undefined });
  assert.deepEqual(await pressWithTerminals([false, "failed"], [false]), { did: ["look", "download", "look", "ask"], delay: null, note: NOT_INSTALLED });
  assert.deepEqual((await pressWithTerminals(["failed", "failed"], [true, true])).did, ["look", "ask", "download", "look", "ask", "install"]);
  // The app hands the failure on instead of turning it into "nothing runs".
  assert.match(readFileSync(new URL("../src/lib/app.ts", import.meta.url), "utf8"), /^ {4}busy: \(\) => api\.busyAny\(\),$/m);
});

// issue: FG-028
test("FG-028 the question is in both languages, and Cancel has the focus", () => {
  for (const [lang, ok] of [["en", "Quit & update anyway"], ["hi", "फिर भी बंद करके अपडेट करें"]]) {
    const texts = JSON.parse(readFileSync(new URL(`../src/locales/${lang}.json`, import.meta.url), "utf8"));
    assert.equal(texts["update.busyOk"], ok);
    for (const k of ["update.busyTitle", "update.busyBody", NOT_INSTALLED]) assert.ok(texts[k], `${lang} ${k}`);
  }
  // The dialog itself, with Enter and Escape, is tried by the self-test's step "update-question".
  const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
  assert.match(read("lib/app.ts"), /ask: \(\) => this\.confirm\(\{ title: t\("update\.busyTitle"\)[^\n]*cancelFirst: true/);
  assert.match(read("components/Overlays.tsx"), /dialog\?\.cancelFirst \? cancel : ok\)\.current\?\.focus\(\)/);
});
