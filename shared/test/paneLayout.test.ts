// issue: FG-010
// Two split panes must tile the whole content area. The split container carried a bare `row`
// class, so the Settings `.row` rule (align-items: center, gap, padding, a column direction
// below 600px) also laid out the panes: each pane shrank to its content height and was centred,
// and the second pane's terminal was fitted to a few pixels.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  leaf,
  split,
  splitClass,
  dividerClass,
  SPLIT_CLASSES,
  paneGeometryProblems,
  rowsFit,
  rects,
  type Node,
  type Rect,
} from "../src/lib/layout.ts";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "..", "src", "styles.css"), "utf8");
const panesTsx = readFileSync(join(here, "..", "src", "components", "Panes.tsx"), "utf8");

/** Every selector in the stylesheet, media blocks included (comments removed). */
function selectors(source: string): string[] {
  const out: string[] = [];
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const re = /([^{}]+)\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean))) {
    const head = m[1].trim();
    if (head.startsWith("@")) continue;
    for (const s of head.split(",")) out.push(s.trim());
  }
  return out;
}

function classesOf(compound: string): string[] {
  return [...compound.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
}

test("split and divider class names are namespaced, never a bare row or column", () => {
  for (const d of ["row", "column"] as const) {
    for (const cls of [...splitClass(d).split(" "), ...dividerClass(d).split(" ")]) {
      assert.ok(SPLIT_CLASSES.includes(cls), `${cls} is not a known split class`);
      assert.match(cls, /^(split|divider)(-|$)/, `${cls} must start with split or divider`);
    }
  }
  // The component builds its classes only through the helpers.
  assert.doesNotMatch(panesTsx, /"(split|divider) " \+/);
  assert.match(panesTsx, /className=\{splitClass\(node\.direction\)\}/);
  assert.match(panesTsx, /className=\{dividerClass\(node\.direction\)\}/);
});

test("no stylesheet rule written for another part of the app can match the split DOM", () => {
  const bare = new Set(["row", "column"]);
  for (const sel of selectors(css)) {
    // Each compound in the selector that could land on a split element.
    for (const compound of sel.split(/[\s>+~]+/).filter(Boolean)) {
      const cls = classesOf(compound);
      if (cls.length === 0) continue;
      const touchesSplit = cls.some((c) => SPLIT_CLASSES.includes(c));
      const onlyGeneric = cls.every((c) => bare.has(c));
      // A rule that names only `.row` / `.column` must not be able to hit split elements:
      // split elements never carry those classes any more.
      if (onlyGeneric) {
        for (const d of ["row", "column"] as const) {
          const emitted = [...splitClass(d).split(" "), ...dividerClass(d).split(" "), "split-cell"];
          assert.ok(!cls.every((c) => emitted.includes(c)), `rule "${sel}" matches the split DOM`);
        }
      }
      if (touchesSplit) {
        assert.ok(
          cls.every((c) => SPLIT_CLASSES.includes(c)),
          `rule "${sel}" mixes split classes with foreign ones (${cls.join(", ")})`,
        );
      }
    }
  }
});

test("the split container and its cells fill their parent", () => {
  assert.match(css, /\.split\s*\{[^}]*display:\s*flex;[^}]*flex:\s*1;[^}]*min-width:\s*0;[^}]*min-height:\s*0;/);
  assert.match(css, /\.split\.split-column\s*\{\s*flex-direction:\s*column;/);
  assert.match(css, /\.split-cell\s*\{[^}]*display:\s*flex;[^}]*min-width:\s*0;[^}]*min-height:\s*0;/);
  assert.match(css, /\.tab-panes\s*\{[^}]*flex:\s*1;[^}]*min-width:\s*0;[^}]*min-height:\s*0;/);
  assert.match(css, /\.pane\s*\{[^}]*flex:\s*1;[^}]*min-width:\s*0;[^}]*min-height:\s*0;/);
  // Nothing in the split DOM may centre or pad its children.
  for (const sel of selectors(css)) {
    if (!classesOf(sel).some((c) => SPLIT_CLASSES.includes(c))) continue;
    const at = css.indexOf(sel + " {");
    if (at < 0) continue;
    const body = css.slice(at + sel.length + 2).split("}")[0];
    assert.doesNotMatch(body, /align-items:\s*center|justify-content|(^|[^-])gap:|padding:/, `rule "${sel}" moves panes`);
  }
});

function screenFor(node: Node, c: Rect): Map<string, Rect> {
  const out = new Map<string, Rect>();
  for (const [id, u] of rects(node)) out.set(id, { x: c.x + u.x * c.w, y: c.y + u.y * c.h, w: u.w * c.w, h: u.h * c.h });
  return out;
}

test("two panes side by side or stacked tile the content area edge to edge", () => {
  const content: Rect = { x: 0, y: 39, w: 1100, h: 661 };
  for (const d of ["row", "column"] as const) {
    const t = split(leaf("a"), "a", d, "b", "s");
    assert.deepEqual(paneGeometryProblems(t, content, screenFor(t, content)), []);
  }
});

test("the reported layout is caught: offset, content-height panes are problems", () => {
  // From the owner's screenshot (CSS px): pane a starts 84px below the top and is 492px
  // tall, pane b sits at 562,330 and is 22px tall, with a 24px gap between them.
  const content: Rect = { x: 0, y: 38, w: 1100, h: 662 };
  const t = split(leaf("a"), "a", "row", "b", "s");
  const bad = new Map<string, Rect>([
    ["a", { x: 0, y: 122, w: 538, h: 492 }],
    ["b", { x: 562, y: 368, w: 538, h: 22 }],
  ]);
  const problems = paneGeometryProblems(t, content, bad);
  assert.ok(problems.some((p) => p.startsWith("a:")));
  assert.ok(problems.some((p) => p.startsWith("b:")));
  assert.ok(problems.some((p) => p.includes("cover")));
  assert.deepEqual(paneGeometryProblems(t, content, new Map([["a", { x: 0, y: 38, w: 550, h: 662 }]])).includes("b: not on screen"), true);
});

test("terminal rows fit their pane: rows * cellHeight never exceeds the host height", () => {
  assert.equal(rowsFit(30, 17, 520), true);
  assert.equal(rowsFit(30, 17, 510), true);
  assert.equal(rowsFit(31, 17, 520), false);
  // The clipped second pane: one row of 17px in a 5px host.
  assert.equal(rowsFit(1, 17, 5), false);
  assert.equal(rowsFit(0, 17, 500), false);
});
