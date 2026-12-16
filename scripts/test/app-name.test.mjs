// The visible name changed once (FG-029): what was derived from it, or must never follow it, is pinned.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...p) => readFileSync(join(root, ...p), "utf8");
const conf = JSON.parse(read("shared", "src-tauri", "tauri.conf.json"));
const dev = JSON.parse(read("shared", "src-tauri", "tauri.dev.conf.json"));

/** Tauri's default upgrade code of an x64 MSI: UUID v5 of the DNS namespace and "<product>.exe.app.x64". */
function defaultUpgradeCode(product) {
  const dns = Buffer.from("6ba7b8109dad11d180b400c04fd430c8", "hex");
  const h = createHash("sha1").update(dns).update(`${product}.exe.app.x64`).digest().subarray(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  return h.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

// issue: FG-029
test("FG-029 the name changed, the identifiers did not", () => {
  assert.deepEqual([conf.productName, conf.identifier], ["Agni Forge", "com.ks.forge"]);
  assert.deepEqual([dev.productName, dev.identifier], ["Agni Forge DEV", "com.ks.forge.dev"]);
  assert.equal(conf.bundle.windows.wix.upgradeCode, defaultUpgradeCode("KS Forge"), "the upgrade code of the old name");
  assert.match(read("shared", "src-tauri", "Cargo.toml"), /^name = "ks-forge"$/m, "the program's file name");
  assert.match(read("shared", "src-tauri", "src", "updates.rs"), /const APP_NAME: &str = "Agni Forge";/);
  assert.match(read("desktop", "windows", "hooks.nsh"), /!define KSF_KEY "KSForge"/);
});

// issue: FG-029
test("FG-029 the texts in both languages use the new name", () => {
  for (const lang of ["en", "hi"]) {
    const text = read("shared", "src", "locales", `${lang}.json`);
    assert.ok(text.includes("Agni Forge") && !text.includes("KS Forge"), lang);
    const strings = read("desktop", "mac", `${lang}.lproj`, "InfoPlist.strings");
    assert.ok(strings.includes("Agni Forge") && !strings.includes("KS Forge"), `${lang}.lproj`);
  }
});
