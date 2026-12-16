import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { failingBlockCommand, shellCheckCommand, sleeperCommand } from "../src/lib/selftestCommands.ts";

// issue: FG-004
test("the failing-block command prints every numbered line before it fails", () => {
  const windows = process.platform === "win32";
  const line = failingBlockCommand(windows, "settings.json");
  const run = windows
    ? spawnSync(line, { shell: "cmd.exe", encoding: "utf8" })
    : spawnSync(line, { shell: "/bin/sh", encoding: "utf8" });
  assert.equal(run.status, 2);
  assert.equal(run.stdout.match(/selftest line \d+/g)?.length, 15);
  assert.match(run.stdout, /error: selftest block failure/);
});

// issue: FG-004
test("the Windows loop is closed before the commands that follow it", () => {
  assert.match(failingBlockCommand(true, "x"), /"\(for \/L %i in \(1,1,15\) do @echo selftest line %i\) & /);
});

/** Runs `line` in Windows PowerShell 5.1, exactly as typed. */
function powershell(line: string) {
  const script = Buffer.from(`${line}; exit $LASTEXITCODE`, "utf16le").toString("base64");
  return spawnSync("powershell.exe", ["-NoProfile", "-EncodedCommand", script], { encoding: "utf8" });
}

// issue: FG-005
test("every Windows line is wrapped so any default shell reads it the same way", () => {
  for (const line of [shellCheckCommand(true).line, sleeperCommand(true), failingBlockCommand(true, "x")]) {
    assert.match(line, /^cmd \/c "[^"]*"$/);
  }
});

// issue: FG-005
test("the Windows lines work in Windows PowerShell 5.1", { skip: process.platform !== "win32" }, () => {
  const check = powershell(shellCheckCommand(true).line);
  assert.equal(check.status, 0);
  assert.equal(check.stdout.trim(), shellCheckCommand(true).want);
  assert.equal(powershell(sleeperCommand(true)).status, 0);
  const block = powershell(failingBlockCommand(true, "settings.json"));
  assert.equal(block.status, 2);
  assert.equal(block.stdout.match(/selftest line \d+/g)?.length, 15);
});

// issue: FG-018
test("the delete lines name one folder, split or quoted, in each shell's words", async () => {
  const { splitDeleteCommand, quotedDeleteCommand, pastedDelete } = await import("../src/lib/selftestCommands.ts");
  assert.equal(splitDeleteCommand("posix", "KS Trash"), "rm -r KS Trash");
  assert.equal(quotedDeleteCommand("posix", "KS Trash"), 'rm -r "KS Trash"');
  assert.equal(splitDeleteCommand("powershell", "KS Trash"), "Remove-Item -Recurse KS Trash");
  assert.equal(quotedDeleteCommand("cmd", "KS Trash"), 'rd /s /q "KS Trash"');
  assert.ok(pastedDelete("posix", "/t/x y").startsWith(" ; rm -rf ") && pastedDelete("posix", "/t/x y").endsWith("\n"));
  assert.ok(pastedDelete("cmd", "C:\\t\\x y").startsWith(" & rd /s /q "));
});
