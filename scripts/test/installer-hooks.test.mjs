// issue: FG-001
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("NSIS hooks evaluate BUNDLEID inside macros, not at top-level include time", () => {
  const nsh = readFileSync(join(root, "desktop", "windows", "hooks.nsh"), "utf8");
  const outsideMacros = nsh.replace(/!macro[\s\S]*?!macroend/g, "");
  assert.doesNotMatch(outsideMacros, /!if[^\n]*BUNDLEID/);
  assert.match(nsh, /!macro KSF_SET_KEY[\s\S]*?!if "\$\{BUNDLEID\}" == "com\.ks\.forge\.dev"[\s\S]*?!macroend/);
  assert.match(nsh, /!macro NSIS_HOOK_POSTINSTALL[\s\S]*?!insertmacro KSF_SET_KEY[\s\S]*?!macroend/);
  assert.match(nsh, /!macro NSIS_HOOK_PREUNINSTALL[\s\S]*?!insertmacro KSF_SET_KEY[\s\S]*?!macroend/);
});
