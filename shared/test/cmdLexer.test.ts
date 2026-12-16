import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCommandContext } from "../src/lib/cmdLexer.ts";

test("parseCommandContext identifies commands, subcommands, flags, pipes and env wrappers", () => {
  const c1 = parseCommandContext("git ch");
  assert.equal(c1.command, "git");
  assert.equal(c1.slot, "subcommand");
  assert.equal(c1.currentToken, "ch");

  const c2 = parseCommandContext("FOO=1 sudo git commit --am");
  assert.equal(c2.command, "git");
  assert.deepEqual(c2.subcommands, ["commit"]);
  assert.equal(c2.slot, "flag");
  assert.equal(c2.currentToken, "--am");

  const c3 = parseCommandContext("cat a.log | rg -n ");
  assert.equal(c3.command, "rg");
  assert.equal(c3.slot, "flagValue");
  assert.equal(c3.prevFlag, "-n");
  assert.equal(c3.afterSpace, true);

  const c4 = parseCommandContext("cd ./sr");
  assert.equal(c4.command, "cd");
  assert.equal(c4.currentToken, "./sr");
});

// issue: FG-009
test("FG-009 lexer keeps escaped spaces and open quotes inside one token", () => {
  const esc = parseCommandContext("cd KS\\ Pro");
  assert.equal(esc.currentToken, "KS Pro");
  assert.equal(esc.rawToken, "KS\\ Pro");
  assert.equal(esc.afterSpace, false);
  const q = parseCommandContext('cd "KS Pro');
  assert.equal(q.currentToken, "KS Pro");
  assert.equal(q.openQuote, '"');
  assert.equal(parseCommandContext("cd KS\\ ").afterSpace, false);
  assert.equal(parseCommandContext("cd KS ").afterSpace, true);
  assert.equal(parseCommandContext("cd C:\\Users\\me").currentToken, "C:\\Users\\me");
});

// issue: FG-009
test("FG-009 backslash escapes only in POSIX shells, never in PowerShell or cmd", () => {
  assert.equal(parseCommandContext("cd KS\\ Pro", "posix").currentToken, "KS Pro");
  for (const shell of ["powershell", "cmd"] as const) {
    assert.equal(parseCommandContext("cd dir\\(x86)", shell).currentToken, "dir\\(x86)");
    assert.equal(parseCommandContext("cd C:\\Program\\ Files (x86)\\", shell).rawToken, "(x86)\\");
    assert.equal(parseCommandContext('cd "C:\\Program Files (x86)\\', shell).currentToken, "C:\\Program Files (x86)\\");
  }
  assert.equal(parseCommandContext("cd dir\\(x86)", "posix").currentToken, "dir(x86)");
});
