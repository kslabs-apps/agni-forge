// issue: FG-008
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ps = readFileSync(join(root, "scripts", "windows", "fg-checks.ps1"), "utf8");
const code = ps.replace(/<#[\s\S]*?#>/, "");

test("fg-checks.ps1 is DEV-only and never touches production", () => {
  assert.ok(!/Join-Path \$env:LOCALAPPDATA 'KS Forge\\ks-forge\.exe'/.test(code), "no production exe fallback");
  assert.ok(!/Remove-Item[^\n]*(com\.ks\.forge|prodDirs|\$d\b)/.test(code), "no deletion of production data");
  assert.ok(!/Copy-Item/.test(code), "no copy and restore of data");
  assert.match(code, /Folder-Hash/, "production data is hashed before and after");
  assert.match(code, /KS Forge DEV/);
  assert.match(code, /Same-Path \$_\.Path \$DevExe/, "processes stopped only by exact DEV exe path");
  assert.ok(!/Stop-Process/.test(code.replace(/Where-Object \{ Same-Path \$_\.Path \$DevExe \} \| Stop-Process/, "")), "no other Stop-Process");
});

test("fg-checks.ps1 keeps the AST-008 status contract", () => {
  assert.match(code, /\[string\]\$RunId/);
  assert.match(code, /\[string\]\$StatusFile/);
  assert.match(code, /\.tmp/);
  assert.match(code, /Move-Item/);
  assert.match(code, /UTF8Encoding\(\$false\)/);
  assert.match(code, /runId = \$RunId; result = \$result/);
});
