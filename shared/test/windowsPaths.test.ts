import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

// The behaviour is tested in delete.rs (fg022_...) and in the real app by the self-test; this keeps both places on
// the one cleaner.
// issue: FG-022
test("the delete confirmation and the Recycle Bin take Windows paths without the raw prefix", () => {
  assert.match(source("shared/src-tauri/src/delete.rs"), /path: shown_path\(&path\.to_string_lossy\(\), cfg!\(windows\)\)/);
  const trash = source("desktop/windows/src/platform.rs").split("pub fn trash_item(")[1].split("\n}\n")[0];
  assert.match(trash, /crate::fs_tree::normalize_fs_path\(/);
});
