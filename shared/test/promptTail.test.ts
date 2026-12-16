import { test } from "node:test";
import assert from "node:assert/strict";
import { tailIsEnd } from "../src/lib/promptTail.ts";

// issue: FG-023
test("blanks a shell wrote over erased text are not text after the cursor", () => {
  assert.equal(tailIsEnd("", false), true);
  assert.equal(tailIsEnd(" ", false), true);
  assert.equal(tailIsEnd("      ", false), true);
  assert.equal(tailIsEnd("     main 12:30", false), true, "a prompt on the right");
});

test("text after the cursor, on this row or continued on the next, is never the end", () => {
  assert.equal(tailIsEnd("x", false), false);
  assert.equal(tailIsEnd(" other", false), false);
  assert.equal(tailIsEnd(" ", true), false);
  assert.equal(tailIsEnd("      ", true), false);
});
