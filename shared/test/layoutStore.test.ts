import { test } from "node:test";
import assert from "node:assert/strict";
import { clampWindowBounds, parseLayout, renameLeaves } from "../src/lib/layoutStore.ts";
import { leaf, split, leaves } from "../src/lib/layout.ts";

test("a saved layout is read back, and broken parts are left out", () => {
  const root = split(split(leaf("a"), "a", "row", "b", "s1"), "b", "column", "c", "s2");
  const saved = { version: 1, activeTab: 1, tabs: [{ root, active: "b", title: "api", icon: "server", color: "#7aa7ff" }, { root: "broken" }], panes: { a: { profile: "zsh", cwd: "/x" }, b: { profile: "bash", cwd: "" }, c: 3 } };
  const p = parseLayout(JSON.parse(JSON.stringify(saved)))!;
  assert.equal(p.version, 1);
  assert.equal(p.tabs.length, 1);
  assert.equal(p.tabs[0].title, "api");
  assert.deepEqual(p.panes.a, { profile: "zsh", cwd: "/x" });
  assert.equal(p.panes.c, undefined);
  assert.equal(parseLayout({ tabs: [], panes: {} }), null);
  assert.equal(parseLayout(null), null);
});

test("session v2 restores sidebar, window bounds and clamps off-screen monitors", () => {
  const savedV2 = {
    version: 2,
    activeTab: 0,
    tabs: [{ root: leaf("a"), active: "a", title: "", icon: "terminal", color: "" }],
    panes: { a: { profile: "pwsh", cwd: "C:\\repo" } },
    sidebar: { open: true, pinnedRoot: "C:\\repo", width: 320 },
    bounds: { x: 2800, y: 120, width: 1200, height: 800, maximized: true, fullscreen: false },
  };
  const p = parseLayout(savedV2)!;
  assert.equal(p.version, 2);
  assert.deepEqual(p.sidebar, { open: true, pinnedRoot: "C:\\repo", width: 320 });
  assert.deepEqual(p.bounds, { x: 2800, y: 120, width: 1200, height: 800, maximized: true, fullscreen: false });

  // Disconnected external monitor falls back onto primary 1440x900 monitor safely.
  const clamped = clampWindowBounds(p.bounds!, [{ x: 0, y: 25, width: 1440, height: 875 }]);
  assert.deepEqual(clamped, { x: 240, y: 100, width: 1200, height: 800, maximized: true, fullscreen: false });

  // Malformed bounds are ignored without dropping tabs.
  const brokenBounds = parseLayout({ ...savedV2, bounds: { x: "bad", y: 0 } })!;
  assert.equal(brokenBounds.tabs.length, 1);
  assert.equal(brokenBounds.bounds, undefined);
});

test("panes get new ids, and a pane that could not start is dropped", () => {
  const root = split(split(leaf("a"), "a", "row", "b", "s1"), "b", "column", "c", "s2");
  let n = 0;
  const renamed = renameLeaves(root, new Map([["a", "x"], ["c", "z"]]), () => `n${++n}`)!;
  assert.deepEqual(leaves(renamed), ["x", "z"]);
  assert.equal(renameLeaves(leaf("q"), new Map(), () => "s"), null);
});
