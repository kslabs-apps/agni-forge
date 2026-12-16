// issue: FG-003
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const stylesPath = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "styles.css");

function mediaBlock(css: string, query: string): string {
  const idx = css.indexOf(query);
  assert.notEqual(idx, -1, `missing media query: ${query}`);
  const start = css.indexOf("{", idx);
  let depth = 0;
  for (let i = start; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) return css.slice(start + 1, i);
    }
  }
  throw new Error(`unclosed media block: ${query}`);
}

test("sidebar stays docked at medium 601-840px widths and only overlays below 600px", () => {
  const css = readFileSync(stylesPath, "utf8");
  const medium = mediaBlock(css, "@media (max-width: 840px)");
  const compact = mediaBlock(css, "@media (max-width: 600px)");
  assert.doesNotMatch(medium, /position:\s*absolute/);
  assert.match(medium, /\.sidebar\s*\{\s*max-width:\s*38vw;/);
  assert.match(compact, /\.sidebar\s*\{[^}]*position:\s*absolute/);
});
