// The self-test's language check (U1) sees a raw key, English left in Hindi and Hindi left in English.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { wrongLanguage } from "../src/lib/selftestText.ts";

const en = { "a.save": "Save", "a.url": "URL", "a.hint": "Opens the folder {name} in a new window", "a.n": { one: "{count} file", other: "{count} files" }, "common.language.hi": "हिन्दी" };
const hi = { "a.save": "सेव करें", "a.url": "URL", "a.hint": "फ़ोल्डर {name} नई विंडो में खुलता है", "a.n": { other: "{count} फ़ाइलें" }, "common.language.hi": "हिन्दी" };

test("a screen in its own language has no problem", () => {
  assert.deepEqual(wrongLanguage(["Save", "URL", "हिन्दी", "My Project", "12:30"], "en", en, hi), []);
  assert.deepEqual(wrongLanguage(["सेव करें", "URL", "हिन्दी", "My Project", "फ़ोल्डर src नई विंडो में खुलता है"], "hi", en, hi), []);
});

test("a key, and a text of the other language, are problems", () => {
  assert.match(wrongLanguage(["a.save"], "en", en, hi)[0], /^key a\.save/);
  assert.match(wrongLanguage(["a.save"], "hi", en, hi)[0], /^key a\.save/);
  assert.match(wrongLanguage(["सेव करें"], "en", en, hi)[0], /Hindi left/);
  assert.match(wrongLanguage(["Save"], "hi", en, hi)[0], /English left in Hindi \(a\.save\)/);
  assert.match(wrongLanguage(["Opens the folder src in a new window"], "hi", en, hi)[0], /a\.hint/);
});

// issue: FG-037
test("FG-037 the language step reads the screens only after one is drawn in the new language", () => {
  const source = readFileSync(new URL("../src/lib/selftestUniversal.ts", import.meta.url), "utf8");
  const step = source.slice(source.indexOf("export async function languageSwitch"));
  const drawn = step.indexOf("the settings drawn in");
  assert.ok(drawn > 0 && drawn < step.indexOf("everyScreen("));
});
