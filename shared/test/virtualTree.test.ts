import { test } from "node:test";
import assert from "node:assert/strict";
import { flattenTree, relPathFor, sliceViewport, type DirCache, type GitSummary, type TreeEntry } from "../src/lib/virtualTree.ts";

function entry(name: string, path: string, kind: "dir" | "file" = "file"): TreeEntry {
  return { name, path, kind, size: 10, modifiedMs: 0, hidden: false, heavy: false };
}

test("flattenTree expands nested folders, propagates git badges, and appends load-more rows", () => {
  const cache = new Map<string, DirCache>([
    ["/repo", { entries: [entry("src", "/repo/src", "dir"), entry("README.md", "/repo/README.md")], total: 2, hasMore: false, nextOffset: 2 }],
    ["/repo/src", { entries: [entry("app.ts", "/repo/src/app.ts")], total: 3, hasMore: true, nextOffset: 1 }],
  ]);
  const git: GitSummary = {
    isRepo: true,
    root: "/repo",
    branch: "dev",
    upstream: "origin/dev",
    ahead: 1,
    behind: 0,
    files: { "src/app.ts": "M" },
    dirs: { src: "M" },
  };
  const rows = flattenTree("/repo", cache, new Set(["/repo/src"]), git);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].type, "entry");
  if (rows[0].type === "entry") {
    assert.equal(rows[0].entry.name, "src");
    assert.equal(rows[0].gitBadge, "M");
    assert.equal(rows[0].depth, 0);
  }
  assert.equal(rows[1].type, "entry");
  if (rows[1].type === "entry") {
    assert.equal(rows[1].entry.name, "app.ts");
    assert.equal(rows[1].depth, 1);
    assert.equal(rows[1].gitBadge, "M");
  }
  assert.equal(rows[2].type, "more");
  if (rows[2].type === "more") assert.equal(rows[2].remaining, 2);
});

test("sliceViewport keeps constant small slice even on 50,000 rows", () => {
  const s = sliceViewport(50_000, 26_000, 520, 26, 8);
  assert.equal(s.totalHeight, 50_000 * 26);
  assert.equal(s.start, 992);
  assert.equal(s.end, 1028);
  assert.equal(s.end - s.start, 36);
  assert.equal(s.topPad, 992 * 26);
});

test("relPathFor handles POSIX, Windows drive casing and WSL UNC paths", () => {
  assert.equal(relPathFor("/Users/dev/proj", "/Users/dev/proj/src/a.ts"), "src/a.ts");
  assert.equal(relPathFor("C:\\Code\\App", "c:\\code\\app\\src\\main.rs"), "src/main.rs");
  assert.equal(relPathFor("\\\\wsl.localhost\\Ubuntu\\home\\me\\repo", "//wsl.localhost/ubuntu/home/me/repo/src/lib.rs"), "src/lib.rs");
  assert.equal(relPathFor("/a/b", "/a/bc/x"), "");
});
