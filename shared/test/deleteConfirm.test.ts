import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDeleteLine } from "../src/lib/deleteCommand.ts";
import { eraseLineBytes, isEnterKey, reviewAfterPlan, reviewDeleteLine, type ReviewInput } from "../src/lib/deleteReview.ts";

const base: ReviewInput = { line: "", shell: "posix", armed: null, typedOn: false, cwd: "/w", nested: false, atEnd: true };
const armed = (inserted: string, cwd = "/w") => ({ inserted, cwd });

// issue: FG-012
test("FG-012 a single literal target is resolved, in every shell's quoting", () => {
  assert.deepEqual(analyzeDeleteLine('rm -r "KS Project"', "posix"), { word: "rm", recursive: true, target: "KS Project", reason: null });
  assert.equal(analyzeDeleteLine("rm -rf KS\\ Project", "posix")?.target, "KS Project");
  assert.equal(analyzeDeleteLine("sudo rm -r x", "posix")?.target, "x");
  assert.equal(analyzeDeleteLine("rm -- -odd", "posix")?.target, "-odd");
  assert.deepEqual(analyzeDeleteLine("Remove-Item -Recurse -Force 'KS Project'", "powershell"), { word: "remove-item", recursive: true, target: "KS Project", reason: null });
  assert.equal(analyzeDeleteLine("Remove-Item 'it''s'", "powershell")?.target, "it's");
  assert.equal(analyzeDeleteLine("rd /s /q \"KS Project\"", "cmd")?.target, "KS Project");
  assert.equal(analyzeDeleteLine("rmdir x", "posix")?.recursive, true);
  assert.equal(analyzeDeleteLine("del a.txt", "cmd")?.recursive, false);
});

// issue: FG-012
test("FG-012 variables, globs, several targets, substitution and operators are never resolved", () => {
  const cases: [string, string][] = [
    ["rm -r $HOME", "variable"],
    ['rm -r "$DIR"', "variable"],
    ["rm -r `pwd`", "variable"],
    ["rm -r $(pwd)", "operator"],
    ["rm -r *", "glob"],
    ["rm -r a?b", "glob"],
    ["rm -r a b", "several"],
    ["rm -r", "none"],
    ["rm -r ~/x", "tilde"],
    ["rm --no-preserve-root -r x", "flag"],
    ["rm -r x; echo", "operator"],
    ["cd y && rm -r x", "operator"],
    ["rm -r x | cat", "operator"],
  ];
  for (const [line, reason] of cases) {
    const a = analyzeDeleteLine(line, "posix");
    assert.ok(a, line);
    assert.equal(a.target, null, line);
    assert.equal(a.reason, reason, line);
  }
  assert.equal(analyzeDeleteLine("rd /s %TEMP%", "cmd")?.reason, "variable");
  assert.equal(analyzeDeleteLine("Remove-Item -Recurse $env:TEMP", "powershell")?.reason, "variable");
  assert.equal(analyzeDeleteLine("Remove-Item -Recurse -Confirm:$false x", "powershell")?.reason, "flag");
  // A quoted star is a literal name.
  assert.equal(analyzeDeleteLine("rm -r 'a*'", "posix")?.target, "a*");
  assert.equal(analyzeDeleteLine("ls -la", "posix"), null);
  assert.equal(analyzeDeleteLine("git rm x", "posix"), null);
});

// issue: FG-012
test("FG-012 a suggested delete is always reviewed; a typed one only with the Settings switch", () => {
  const line = 'rm -r "KS Project"';
  assert.deepEqual(reviewDeleteLine({ ...base, line, armed: armed(line) }), { kind: "plan", target: "KS Project", suggested: true, recursive: true });
  assert.deepEqual(reviewDeleteLine({ ...base, line }), { kind: "pass" });
  assert.deepEqual(reviewDeleteLine({ ...base, line, typedOn: true }), { kind: "plan", target: "KS Project", suggested: false, recursive: true });
  for (const l of ["rm -r x", "rmdir x", "rd /s x", "Remove-Item x"]) {
    assert.notEqual(reviewDeleteLine({ ...base, line: l, typedOn: true }).kind, "pass", l);
  }
  // Other commands and typed deletes with no folder form that cannot be read run as in any terminal.
  assert.deepEqual(reviewDeleteLine({ ...base, line: "ls", typedOn: true, armed: armed("rm x") }), { kind: "pass" });
  assert.deepEqual(reviewDeleteLine({ ...base, line: "rm *.log", typedOn: true }), { kind: "pass" });
});

// issue: FG-012
test("FG-012 a changed command, another folder or a nested shell is asked about, never guessed", () => {
  const line = 'rm -r "KS Project"';
  const a = armed(line);
  assert.deepEqual(reviewDeleteLine({ ...base, line: 'rm -r "KS Project" x', armed: a }), { kind: "unresolved", reason: "changed" });
  assert.deepEqual(reviewDeleteLine({ ...base, line: "rm -r $HOME", armed: a }), { kind: "unresolved", reason: "changed" });
  assert.deepEqual(reviewDeleteLine({ ...base, line, armed: a, cwd: "/other" }), { kind: "unresolved", reason: "folder" });
  assert.deepEqual(reviewDeleteLine({ ...base, line, armed: a, cwd: "" }), { kind: "unresolved", reason: "folder" });
  assert.deepEqual(reviewDeleteLine({ ...base, line, armed: a, nested: true }), { kind: "unresolved", reason: "nested" });
  assert.deepEqual(reviewDeleteLine({ ...base, line, armed: a, atEnd: false }), { kind: "unresolved", reason: "edited" });
  // Typed, with the switch on, recursive and unreadable: asked. Not recursive and unreadable: passes.
  assert.deepEqual(reviewDeleteLine({ ...base, line: "rm -r $X", typedOn: true }), { kind: "unresolved", reason: "variable" });
  assert.deepEqual(reviewDeleteLine({ ...base, line, typedOn: true, nested: true }), { kind: "unresolved", reason: "nested" });
  assert.deepEqual(reviewDeleteLine({ ...base, line: "rm x", typedOn: true, nested: true }), { kind: "pass" });
});

// issue: FG-012
test("FG-012 after the lookup: protected and missing recursive targets are asked, typed files run", () => {
  assert.deepEqual(reviewAfterPlan({ ok: true, kind: "dir" }, true, true), { kind: "resolved" });
  assert.deepEqual(reviewAfterPlan({ ok: true, kind: "file" }, true, false), { kind: "resolved" });
  assert.deepEqual(reviewAfterPlan({ ok: true, kind: "file" }, false, false), { kind: "pass" });
  assert.deepEqual(reviewAfterPlan({ ok: true, kind: "dir" }, false, false), { kind: "resolved" });
  assert.deepEqual(reviewAfterPlan({ ok: false, code: "error.deleteProtected" }, false, true), { kind: "unresolved", reason: "protected" });
  assert.deepEqual(reviewAfterPlan({ ok: false, code: "error.deleteProtected" }, true, false), { kind: "unresolved", reason: "protected" });
  assert.deepEqual(reviewAfterPlan({ ok: false, code: "error.deleteNotFound" }, true, true), { kind: "unresolved", reason: "notFound" });
  assert.deepEqual(reviewAfterPlan({ ok: false, code: "error.deleteNotFound" }, false, true), { kind: "unresolved", reason: "notFound" });
  assert.deepEqual(reviewAfterPlan({ ok: false, code: "error.deleteNotFound" }, false, false), { kind: "pass" });
  assert.deepEqual(reviewAfterPlan({ ok: false, code: "error.deleteUnsafe" }, false, true), { kind: "unresolved", reason: "unsafe" });
  assert.deepEqual(reviewAfterPlan({ ok: false, code: "error.deleteUnsafe" }, false, false), { kind: "pass" });
});

// issue: FG-012
test("FG-012 every form of Enter is taken, and erasing the line counts characters", () => {
  const k = (key: string, ctrlKey = false) => ({ key, ctrlKey, metaKey: false, altKey: false });
  assert.ok(isEnterKey(k("Enter")) && isEnterKey(k("j", true)) && isEnterKey(k("m", true)));
  assert.ok(!isEnterKey(k("j")) && !isEnterKey(k("a", true)));
  assert.equal(eraseLineBytes("rm é"), "\x7f\x7f\x7f\x7f");
  assert.equal(eraseLineBytes("日本"), "\x7f\x7f");
});
