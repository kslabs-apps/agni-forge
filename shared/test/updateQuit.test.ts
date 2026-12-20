import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { quitAfterUpdate, updateThenQuit } from "../src/lib/updateQuit.ts";

interface Press {
  /** What each look at the terminals finds; "failed": the look itself fails. */
  running: (boolean | "failed")[];
  answers?: boolean[];
  downloaded?: boolean;
  installed?: number | null;
}

/** "Install" as `App.installUpdate` runs it, with what it did in order. */
async function press({ running, answers = [], downloaded = true, installed = 1500 }: Press) {
  const did: string[] = [];
  const delay = await updateThenQuit({
    busy: async () => {
      did.push("look");
      const found = running.shift()!;
      if (found === "failed") throw new Error("pty_busy_any failed");
      return found;
    },
    ask: async () => (did.push("ask"), answers.shift()!),
    download: async () => (did.push("download"), downloaded),
    keepOpen: async () => void did.push("keep open"),
    install: async () => (did.push("install"), installed),
  });
  return { did, delay };
}

// issue: FG-026
test("FG-026 the app quits only when the update was handed over, after the time Rust gives", async () => {
  assert.equal((await press({ running: [false, false], installed: 6000 })).delay, 6000);
  assert.equal((await press({ running: [false, false], installed: null })).delay, null, "refused or failed");
  assert.deepEqual(await press({ running: [false], downloaded: false }), { did: ["look", "download"], delay: null });
});

// issue: FG-028
test("FG-028 with every terminal idle the update goes straight on", async () => {
  assert.deepEqual(await press({ running: [false, false] }), { did: ["look", "download", "look", "install"], delay: 1500 });
});

// issue: FG-028
test("FG-028 a running command asks before the download, and Cancel changes nothing", async () => {
  assert.deepEqual(await press({ running: [true], answers: [false] }), { did: ["look", "ask"], delay: null });
});

// issue: FG-028
test("FG-028 'Quit & update anyway' goes on, and is asked again while the command still runs", async () => {
  assert.deepEqual((await press({ running: [true, false], answers: [true] })).did, ["look", "ask", "download", "look", "install"]);
  assert.deepEqual((await press({ running: [true, true], answers: [true, true] })).did, ["look", "ask", "download", "look", "ask", "install"]);
});

// issue: FG-028
test("FG-028 a command started during the download asks; Cancel then installs nothing, keeps the app open and says so", async () => {
  assert.deepEqual(await press({ running: [false, true], answers: [false] }), { did: ["look", "download", "look", "ask", "keep open"], delay: null });
});

// issue: FG-028
test("FG-028 a look that fails counts as a running command, before and after the download", async () => {
  assert.deepEqual(await press({ running: ["failed"], answers: [false] }), { did: ["look", "ask"], delay: null });
  assert.deepEqual(await press({ running: [false, "failed"], answers: [false] }), { did: ["look", "download", "look", "ask", "keep open"], delay: null });
  assert.deepEqual((await press({ running: ["failed", "failed"], answers: [true, true] })).did, ["look", "ask", "download", "look", "ask", "install"]);
  // The app hands the failure on instead of turning it into "nothing runs".
  assert.match(readFileSync(new URL("../src/lib/app.ts", import.meta.url), "utf8"), /^ {4}busy: \(\) => api\.busyAny\(\),$/m);
});

// issue: FG-028
test("FG-028 the question is in both languages, and Cancel has the focus", () => {
  for (const [lang, ok] of [["en", "Quit & update anyway"], ["hi", "फिर भी बंद करके अपडेट करें"]]) {
    const texts = JSON.parse(readFileSync(new URL(`../src/locales/${lang}.json`, import.meta.url), "utf8"));
    assert.equal(texts["update.busyOk"], ok);
    for (const k of ["update.busyTitle", "update.busyBody", "update.notInstalled"]) assert.ok(texts[k], `${lang} ${k}`);
  }
  // The dialog itself, with Enter and Escape, is tried by the self-test's step "update-question".
  const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
  assert.match(read("lib/app.ts"), /ask: \(\) => this\.confirm\(\{ title: t\("update\.busyTitle"\)[^\n]*cancelFirst: true/);
  assert.match(read("components/Overlays.tsx"), /dialog\?\.cancelFirst \? cancel : ok\)\.current\?\.focus\(\)/);
});

/** What the quit did, with a clock we move: `save` and `quit` are the app's, `timers` is ours. */
function quitting(save: () => Promise<void>) {
  mock.timers.enable({ apis: ["setTimeout"] });
  const did: string[] = [];
  quitAfterUpdate(1500, {
    save: async () => (did.push("save"), save()),
    quit: async () => void did.push("quit"),
  });
  return { did };
}

// issue: FG-039 (Karya Code CD-016: the task that had to quit the app was dropped before its wait)
test("FG-039 after Install the app saves and then really quits, once the time Rust gave is over", async () => {
  const { did } = quitting(async () => {});
  assert.deepEqual(did, [], "first the person reads the note");
  mock.timers.tick(1499);
  assert.deepEqual(did, []);
  mock.timers.tick(1);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(did, ["save", "quit"]);
  mock.timers.reset();
});

// issue: FG-039
test("FG-039 a save that fails or never answers cannot keep the app open", async () => {
  const failing = quitting(async () => Promise.reject(new Error("disk")));
  mock.timers.tick(1500);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(failing.did, ["save", "quit"]);
  mock.timers.reset();
  const hanging = quitting(() => new Promise(() => {}));
  mock.timers.tick(1500);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(hanging.did, ["save"], "it waits a little for the save");
  mock.timers.tick(5000);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(hanging.did, ["save", "quit"]);
  mock.timers.reset();
});

// issue: FG-039
test("FG-039 the quit is planned before anything that can fail, and Windows quits at once", async () => {
  const app = readFileSync(new URL("../src/lib/app.ts", import.meta.url), "utf8");
  const install = app.slice(app.indexOf("async installUpdate()"), app.indexOf("async quit()"));
  assert.match(install, /quitAfterUpdate\(delay, /);
  assert.ok(install.indexOf("quitAfterUpdate(") < install.indexOf("this.updates.refresh()"), "a refresh that fails must not keep the app");
  mock.timers.enable({ apis: ["setTimeout"] });
  const did: string[] = [];
  void quitAfterUpdate(0, { save: async () => void did.push("save"), quit: async () => void did.push("quit") });
  mock.timers.tick(0);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(did, ["save", "quit"]);
  mock.timers.reset();
});
