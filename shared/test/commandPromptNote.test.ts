import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

// issue: FG-024
test("Settings says on Windows that Command Prompt has no autocomplete, fix-it or delete confirmation", () => {
  const src = read("../src/components/Settings.tsx");
  for (const key of ["settings.confirmTypedDeletesHint", "settings.autocompleteEnabledHint"]) {
    assert.ok(src.includes(`withCommandPromptNote(t("${key}"), platform)`), `${key} carries the note`);
  }
  assert.match(src, /platform === "windows" \? `\$\{hint\} \$\{t\("settings\.commandPromptNote"\)\}` : hint/);
  for (const lang of ["en", "hi"]) {
    const note = JSON.parse(read(`../src/locales/${lang}.json`))["settings.commandPromptNote"];
    assert.match(note, /Command Prompt/);
    assert.match(note, /PowerShell/);
  }
});
