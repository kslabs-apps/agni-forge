import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// issue: FG-020
test("an empty prompt drops the suggestion still being worked out for the line that ran", () => {
  const src = readFileSync(new URL("../src/lib/app.ts", import.meta.url), "utf8");
  const at = src.indexOf("if (!line || line.length > 512) {");
  assert.ok(at > 0, "the empty-prompt branch of onPromptInputChanged moved: update this pin");
  const branch = src.slice(at, at + 420);
  assert.match(branch, /this\.acGen\+\+/);
  assert.match(branch, /clearTimeout\(this\.acTimer\)/);
});
