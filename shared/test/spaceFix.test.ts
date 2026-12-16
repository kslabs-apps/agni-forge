import { test } from "node:test";
import assert from "node:assert/strict";
import { fixSplitPathCommand, splitPathLookupWords } from "../src/lib/spaceFix.ts";

const entries = ["KS Project", "notes.txt", "My Docs", "a b c"];

// issue: FG-009
test("FG-009 joins split words into the existing name and quotes it for the shell", () => {
  assert.equal(fixSplitPathCommand("cd KS Project", entries, "posix"), 'cd "KS Project"');
  assert.equal(fixSplitPathCommand("cd KS Project", entries, "powershell"), "cd 'KS Project'");
  assert.equal(fixSplitPathCommand("cd /d KS Project", entries, "cmd"), 'cd /d "KS Project"');
  assert.equal(fixSplitPathCommand("ls -la My  Docs", entries, "posix"), 'ls -la "My Docs"');
  assert.equal(fixSplitPathCommand("cat a b c", entries, "posix"), 'cat "a b c"');
});

test("FG-009 no hint when nothing matches or the words were already quoted", () => {
  assert.equal(fixSplitPathCommand("cd KS Other", entries, "posix"), null);
  assert.equal(fixSplitPathCommand('cd "KS Project"', entries, "posix"), null);
  assert.equal(fixSplitPathCommand("cd KS\\ Project", entries, "posix"), null);
  assert.equal(fixSplitPathCommand("cd notes.txt", entries, "posix"), null);
  assert.equal(fixSplitPathCommand("KS Project", entries, "posix"), null);
});

test("FG-009 lookup words need two or more plain arguments", () => {
  assert.deepEqual(splitPathLookupWords("cd KS Project"), ["KS", "Project"]);
  assert.deepEqual(splitPathLookupWords("cd KS"), []);
  assert.deepEqual(splitPathLookupWords('cd "KS Project"'), []);
});

import { commandClass, commandWord, splitPathReadings } from "../src/lib/spaceFix.ts";
import { fixRowParts, nextFixSelection } from "../src/lib/fixRows.ts";

// issue: FG-011
test("FG-011 grep and the delete commands get a drop-down; other commands keep the single bar", () => {
  for (const c of ["rm -r KS Project", "rmdir KS Project", "del KS Project", "rd /s KS Project", "Remove-Item KS Project", "sudo rm -rf KS Project", "/bin/rm KS Project", "RM.exe KS Project"]) {
    assert.equal(commandClass(c), "delete", c);
  }
  assert.equal(commandClass("grep -n todo KS Project"), "grep");
  for (const c of ["cd KS Project", "ls KS Project", "open KS Project", "mv KS Project x", "git rm KS Project", "echo rm KS Project"]) {
    assert.equal(commandClass(c), "ordinary", c);
  }
  assert.equal(commandWord("sudo -E rm x"), "rm");
});

// issue: FG-011
test("FG-011 every reading is offered, other words stay as typed, longest join first", () => {
  const names = ["My Docs", "Old", "My Docs Old", "KS Project"];
  const r = splitPathReadings("rm -r My Docs Old", names, "posix");
  assert.deepEqual(r.map((x) => x.command), ['rm -r "My Docs Old"', 'rm -r "My Docs" Old']);
  assert.deepEqual(r[1].names, ["My Docs"]);
  // A word that is not a name is never invented into a reading.
  assert.deepEqual(splitPathReadings("rm KS Other", names, "posix"), []);
  // Quoted words, flags and operators are left alone.
  assert.deepEqual(splitPathReadings('rm "KS Project"', names, "posix"), []);
  assert.deepEqual(splitPathReadings("rm KS $X Project", names, "posix"), []);
  assert.equal(splitPathReadings("Remove-Item KS Project", names, "powershell")[0].command, "Remove-Item 'KS Project'");
});

// issue: FG-011
test("FG-011 grep reads a joined name as the search text or as a file", () => {
  const r = splitPathReadings("grep KS Project", ["KS Project"], "posix");
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].roles, ["pattern"]);
  const f = splitPathReadings("grep todo KS Project", ["KS Project"], "posix");
  assert.deepEqual(f[0].roles, ["path"]);
  assert.equal(f[0].command, 'grep todo "KS Project"');
});

// issue: FG-011
test("FG-011 delete rows say what they remove; the first row is Keep as typed", () => {
  const keep = { kind: "keep" as const, command: "rm KS Project", targets: [] };
  assert.deepEqual(fixRowParts(keep, "delete"), [{ key: "fix.keep", name: "" }]);
  const row = { kind: "reading" as const, command: 'rm -r "KS Project"', targets: [{ name: "KS Project", kind: "dir" as const, role: "path" as const }] };
  assert.deepEqual(fixRowParts(row, "delete"), [{ key: "fix.deleteFolder", name: "KS Project" }]);
  assert.equal(fixRowParts({ ...row, targets: [{ ...row.targets[0], kind: "file" }] }, "delete")[0].key, "fix.deleteFile");
  assert.equal(fixRowParts(row, "grep")[0].key, "fix.grepFile");
});

// issue: FG-011
test("FG-011 the drop-down selection wraps and starts on Keep as typed", () => {
  assert.equal(nextFixSelection(0, 3, -1), 2);
  assert.equal(nextFixSelection(2, 3, 1), 0);
  assert.equal(nextFixSelection(0, 3, 1), 1);
  assert.equal(nextFixSelection(0, 0, 1), 0);
});
