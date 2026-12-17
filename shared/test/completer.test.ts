import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCompletions, ptyDeltaForSuggestion } from "../src/lib/completer.ts";

test("buildCompletions produces inline ghost text and context-aware git branches", () => {
  const res = buildCompletions({
    line: "git swi",
    history: [{ command: "git switch dev", cwd: "/repo", exitCode: 0, count: 4, lastMs: Date.now(), score: 5 }],
    gitRefs: { branches: ["dev", "main", "feat/tree"], tags: [], remotes: ["origin"], changedFiles: [] },
    recipes: [],
    pathCandidates: [],
    pathCommands: ["git", "grep"],
    sshHosts: [],
  });
  assert.equal(res.ghostSuffix, "tch dev");
  assert.ok(res.items.some((i) => i.kind === "subcommand" && i.insert === "switch"));

  const branchRes = buildCompletions({
    line: "git switch fe",
    history: [],
    gitRefs: { branches: ["dev", "main", "feat/tree"], tags: [], remotes: ["origin"], changedFiles: [] },
    recipes: [],
    pathCandidates: [],
    pathCommands: [],
    sshHosts: [],
  });
  assert.equal(branchRes.items[0].insert, "feat/tree");
  assert.equal(ptyDeltaForSuggestion(branchRes.context, branchRes.items[0]), "at/tree");
});

test("buildCompletions suggests npm scripts and computes safe suffix/backspace deltas", () => {
  const res = buildCompletions({
    line: "npm run bu",
    history: [],
    gitRefs: null,
    recipes: [{ id: "pkg:build", name: "npm: build", command: "npm run build", description: "vite build", source: "npm", cwd: "/repo" }],
    pathCandidates: [],
    pathCommands: [],
    sshHosts: [],
  });
  assert.equal(res.items[0].insert, "build");
  assert.equal(ptyDeltaForSuggestion(res.context, res.items[0]), "ild");

  const fuzzyRes = buildCompletions({
    line: "npm run bld",
    history: [],
    gitRefs: null,
    recipes: [{ id: "pkg:build", name: "npm: build", command: "npm run build", description: "vite build", source: "npm", cwd: "/repo" }],
    pathCandidates: [],
    pathCommands: [],
    sshHosts: [],
  });
  assert.equal(ptyDeltaForSuggestion(fuzzyRes.context, fuzzyRes.items[0]), "\x7f\x7f\x7fbuild");
});

// issue: FG-009
const spaced = (line: string, shell: "posix" | "powershell" | "cmd" = "posix") =>
  buildCompletions({
    line,
    history: [],
    gitRefs: null,
    recipes: [],
    pathCandidates: [{ label: "KS Project/", insert: "KS Project/", kind: "dir" }],
    pathCommands: [],
    sshHosts: [],
    shell,
  });

test("FG-009 a folder name with a space is offered escaped and quoted on zsh/bash", () => {
  const res = spaced("cd KS");
  const forms = res.items.filter((i) => i.kind === "path");
  assert.deepEqual(forms.map((i) => i.insert), ["KS\\ Project/", '"KS Project"/']);
  assert.deepEqual(forms.map((i) => i.form), ["escaped", "quoted"]);
  assert.equal(ptyDeltaForSuggestion(res.context, forms[0]), "\\ Project/");
  assert.equal(ptyDeltaForSuggestion(res.context, forms[1]), "\x7f\x7f" + '"KS Project"/');
});

test("FG-009 PowerShell and cmd get the quoted form only", () => {
  assert.deepEqual(spaced("cd KS", "powershell").items.map((i) => i.insert), ["'KS Project/'"]);
  assert.deepEqual(spaced("cd KS", "cmd").items.map((i) => i.insert), ['"KS Project/"']);
});

test("FG-009 a token that opened a quote is completed inside it and closed", () => {
  const res = spaced('cd "KS');
  assert.deepEqual(res.items.map((i) => i.insert), ['"KS Project"/']);
  assert.equal(ptyDeltaForSuggestion(res.context, res.items[0]), ' Project"/');
  const single = spaced("cd 'KS Pro");
  assert.equal(ptyDeltaForSuggestion(single.context, single.items[0]), "ject'/");
});

test("FG-009 a half-typed escaped name still completes, and names without specials stay plain", () => {
  const res = spaced("cd KS\\ Pro");
  assert.equal(res.context.currentToken, "KS Pro");
  assert.equal(ptyDeltaForSuggestion(res.context, res.items[0]), "ject/");
  const plain = buildCompletions({ ...{ line: "cd sr", history: [], gitRefs: null, recipes: [], pathCommands: [], sshHosts: [] }, pathCandidates: [{ label: "src/", insert: "src/", kind: "dir" }] });
  assert.deepEqual(plain.items.map((i) => i.insert), ["src/"]);
});

test("FG-009 home prefix stays outside the quotes so the shell expands it", () => {
  const res = buildCompletions({
    line: "cd ~/KS",
    history: [],
    gitRefs: null,
    recipes: [],
    pathCandidates: [{ label: "KS Project/", insert: "~/KS Project/", kind: "dir" }],
    pathCommands: [],
    sshHosts: [],
  });
  assert.deepEqual(res.items.map((i) => i.insert), ["~/KS\\ Project/", '~/"KS Project"/']);
});

import { quoteStyleOf } from "../src/lib/shellQuote.ts";
import { fixMenuGeometry, popupGeometry } from "../src/lib/acLayout.ts";

const onWindows = (line: string, shell: "powershell" | "cmd", windows: boolean) =>
  buildCompletions({
    line,
    history: [],
    gitRefs: null,
    recipes: [],
    pathCandidates: [{ label: "KS Project/", insert: "KS Project/", kind: "dir" }],
    pathCommands: [],
    sshHosts: [],
    shell,
    windows,
  });

// issue: FG-014
test("FG-014 on Windows a PowerShell or cmd folder ends with a backslash, and the quote tag matches the quote", () => {
  const ps = onWindows("cd KS", "powershell", true).items[0];
  assert.equal(ps.insert, "'KS Project\\'");
  assert.equal(quoteStyleOf(ps.insert), "single");
  const cmd = onWindows("cd KS", "cmd", true).items[0];
  assert.equal(cmd.insert, '"KS Project\\"');
  assert.equal(quoteStyleOf(cmd.insert), "double");
  assert.equal(quoteStyleOf('"KS Project"/'), "double");
  assert.equal(quoteStyleOf("~/'x y'"), "single");
  // pwsh on macOS and a word the user already wrote with `/` keep the slash.
  assert.equal(onWindows("cd KS", "powershell", false).items[0].insert, "'KS Project/'");
  assert.equal(onWindows("cd ./KS", "powershell", true).items[0].insert, "'KS Project/'");
});

// issue: FG-015
test("FG-015 the popup always fits a narrow pane and keeps inside it", () => {
  for (const hostW of [120, 160, 200, 240, 400, 900]) {
    const g = popupGeometry({ left: hostW - 10, top: 100, cellHeight: 18 }, hostW, 400, 6);
    assert.ok(g.left >= 0 && g.left + g.width <= hostW, `width ${hostW}: ${JSON.stringify(g)}`);
    assert.ok(g.top >= 0 && g.top + g.maxHeight <= 400, `height ${hostW}: ${JSON.stringify(g)}`);
  }
  assert.equal(popupGeometry({ left: 0, top: 10, cellHeight: 18 }, 900, 500, 3).width, 380);
});

// issue: FG-033
test("FG-033 the popup and the drop-down stay inside a pane narrower than their usual minimum", () => {
  for (const hostW of [60, 79, 96, 104, 111, 112]) {
    for (const left of [0, 20, hostW]) {
      const at = { left, top: 100, cellHeight: 18 };
      for (const g of [popupGeometry(at, hostW, 400, 6), fixMenuGeometry(at, hostW, 400, ["rm x"])]) {
        assert.ok(g.left >= 0 && g.left + g.width <= hostW, `width ${hostW} from ${left}: ${JSON.stringify(g)}`);
      }
    }
  }
  assert.deepEqual([popupGeometry({ left: 0, top: 10, cellHeight: 18 }, 900, 500, 3).left, popupGeometry({ left: 899, top: 10, cellHeight: 18 }, 900, 500, 3).left], [8, 512]);
});

// issue: FG-015
test("FG-015 the popup goes above the cursor near the bottom and shrinks to the room it has", () => {
  const low = popupGeometry({ left: 20, top: 360, cellHeight: 18 }, 600, 400, 12);
  assert.ok(low.above && low.top + low.maxHeight <= 360);
  const high = popupGeometry({ left: 20, top: 20, cellHeight: 18 }, 600, 400, 12);
  assert.ok(!high.above && high.top === 42);
});

// issue: FG-021
test("FG-021 the fix-it drop-down goes above a cursor near the bottom and stays inside a narrow pane", () => {
  const low = fixMenuGeometry({ left: 20, top: 520, cellHeight: 18 }, 138, 662, ["a", "b", "c", "d"]);
  assert.ok(low.above, "no room below the cursor");
  assert.ok(low.top >= 0 && low.top + low.maxHeight <= 520, JSON.stringify(low));
  assert.ok(low.left >= 0 && low.left + low.width <= 138, JSON.stringify(low));
  const high = fixMenuGeometry({ left: 20, top: 20, cellHeight: 18 }, 900, 662, ["a", "b", "c", "d"]);
  assert.ok(!high.above && high.top === 42 && high.maxHeight <= 380);
});

// issue: FG-025
test("FG-025 a long command in the fix-it drop-down is shown whole, and the menu makes room for its lines", () => {
  const long = "Remove-Item -Recurse 'KS Holiday Photos 2026 backup from the old laptop'";
  const at = { left: 20, top: 520, cellHeight: 18 };
  // Room for the short rows below the cursor, not for the long ones: the menu moves above it.
  assert.equal(fixMenuGeometry(at, 900, 700, ["rm x"]).above, false);
  assert.equal(fixMenuGeometry(at, 900, 700, [long, long]).above, true);
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.ac-fix-row \.ac-label \{[^}]*white-space: normal;[^}]*overflow-wrap: anywhere;/);
});
