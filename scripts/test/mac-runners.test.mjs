// No push and no pull request waits for a hosted Mac (D62): CI's macOS job runs by hand only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const folder = new URL("../../.github/workflows/", import.meta.url);
const read = (name) => readFileSync(new URL(name, folder), "utf8").replace(/\r/g, "").replace(/^\s*#.*$/gm, "");
/** The text of a workflow's `on:` block. */
const triggers = (text) => /\non:\n((?:[ ].*\n|\n)*)/.exec(text)[1];

test("a workflow that a push or pull request starts asks for a Mac only when run by hand", () => {
  for (const name of readdirSync(folder).filter((f) => f.endsWith(".yml"))) {
    const text = read(name);
    const on = triggers(text);
    // A release is started by a tag, never by a pushed commit.
    const routine = /^  pull_request/m.test(on) || (/^  push:/m.test(on) && !/^    tags:/m.test(on));
    if (!routine) continue;
    const mac = text.split("\n").filter((l) => /macos-/.test(l));
    for (const line of mac) {
      if (/^\s*runs-on:/.test(line)) {
        assert.match(line, /github\.actor == 'kumasumit'/, name);
        assert.match(line, /github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.head\.repo\.full_name == github\.repository/, name);
        continue;
      }
      const [, hand, other] = /github\.event_name == 'workflow_dispatch' && '([^']*)' \|\| '([^']*)'/.exec(line) ?? assert.fail(`${name}: ${line.trim()}`);
      assert.ok(JSON.parse(hand).includes("macos-15"), name);
      assert.deepEqual(JSON.parse(other), ["windows-2025"], name);
    }
  }
  const ci = triggers(read("ci.yml"));
  assert.match(ci, /^  workflow_dispatch:/m);
  // One trunk: main, and the pull requests into it.
  assert.match(ci, /^    branches: \[main\]$/m);
  assert.match(ci, /^  pull_request:$/m);
});

test("nothing on a schedule asks for a Mac", () => {
  for (const name of readdirSync(folder).filter((f) => f.endsWith(".yml"))) {
    const text = read(name);
    if (/^  schedule:/m.test(triggers(text))) assert.doesNotMatch(text, /macos-|KS_MAC_RUNNER/, name);
  }
});

test("a DEV build skips its Mac tests only after a CI run that had a macOS job", () => {
  const [mac, windows] = read("release.yml").split("\n  mac:\n")[1].split("\n  windows:\n");
  assert.match(mac, /ci-passed-mac != 'true'/);
  assert.match(windows, /ci-passed != 'true'/);
});
