// issue: FG-013
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// Every folder or volume kind a terminal makes macOS ask about (FG-016 added the two volume keys).
const KEYS = [
  "NSDesktopFolderUsageDescription",
  "NSDocumentsFolderUsageDescription",
  "NSDownloadsFolderUsageDescription",
  "NSRemovableVolumesUsageDescription",
  "NSNetworkVolumesUsageDescription",
];
const keysOf = (text, re) => [...text.matchAll(re)].map((m) => m[1]).filter((k) => /UsageDescription$/.test(k)).sort();
const read = (...p) => readFileSync(join(root, "desktop", "mac", ...p), "utf8");

test("Info.plist has the three folder purpose strings and lists English and Hindi", () => {
  const plist = read("Info.plist");
  for (const k of KEYS) assert.match(plist, new RegExp(`<key>${k}</key>\\s*<string>[^<]{20,}</string>`));
  assert.match(plist, /<key>CFBundleLocalizations<\/key>\s*<array>\s*<string>en<\/string>\s*<string>hi<\/string>/);
});

test("English and Hindi InfoPlist.strings carry the same keys, and Hindi is Devanagari", () => {
  const en = read("en.lproj", "InfoPlist.strings");
  const hi = read("hi.lproj", "InfoPlist.strings");
  for (const k of KEYS) {
    assert.match(en, new RegExp(`"${k}" = "[^"]{20,}";`));
    const m = hi.match(new RegExp(`"${k}" = "([^"]{20,})";`));
    assert.ok(m, k);
    assert.match(m[1], /[ऀ-ॿ]/);
  }
});

test("the Mac config copies both strings files into the bundle's Resources", () => {
  const conf = JSON.parse(read("tauri.conf.json"));
  const files = conf.bundle.macOS.files;
  assert.equal(files["Resources/en.lproj/InfoPlist.strings"], "../../desktop/mac/en.lproj/InfoPlist.strings");
  assert.equal(files["Resources/hi.lproj/InfoPlist.strings"], "../../desktop/mac/hi.lproj/InfoPlist.strings");
});

// issue: FG-016
test("every purpose string key is in Info.plist, English and Hindi, and nothing else is", () => {
  const plist = keysOf(read("Info.plist"), /<key>([^<]+)<\/key>/g);
  const en = keysOf(read("en.lproj", "InfoPlist.strings"), /^"([^"]+)" =/gm);
  const hi = keysOf(read("hi.lproj", "InfoPlist.strings"), /^"([^"]+)" =/gm);
  assert.deepEqual(plist, [...KEYS].sort());
  assert.deepEqual(en, plist);
  assert.deepEqual(hi, plist);
});

// issue: FG-016
test("a purpose string names Agni Forge in all three files, and Hindi keeps the Latin product name", () => {
  for (const k of KEYS) {
    const en = read("en.lproj", "InfoPlist.strings").match(new RegExp(`"${k}" = "([^"]+)";`))[1];
    const hi = read("hi.lproj", "InfoPlist.strings").match(new RegExp(`"${k}" = "([^"]+)";`))[1];
    const inPlist = read("Info.plist").match(new RegExp(`<key>${k}</key>\\s*<string>([^<]+)</string>`))[1];
    assert.equal(inPlist, en, `${k}: Info.plist and en.lproj differ`);
    assert.ok(en.startsWith("Agni Forge") && hi.startsWith("Agni Forge"), k);
  }
});
