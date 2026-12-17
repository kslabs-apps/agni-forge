import { test } from "node:test";
import assert from "node:assert/strict";
import { tailIsEnd } from "../src/lib/promptTail.ts";

// issue: FG-023
test("blanks a shell wrote over erased text are not text after the cursor", () => {
  assert.equal(tailIsEnd("", ""), true);
  assert.equal(tailIsEnd(" ", ""), true);
  assert.equal(tailIsEnd("      ", ""), true);
  assert.equal(tailIsEnd("     main 12:30", ""), true, "a prompt on the right");
});

test("text after the cursor, on this row or continued on the next, is never the end", () => {
  assert.equal(tailIsEnd("x", ""), false);
  assert.equal(tailIsEnd(" other", ""), false);
  assert.equal(tailIsEnd(" ", "ing"), false);
  assert.equal(tailIsEnd("      ", "  rest"), false);
});

// issue: FG-032
test("the blank rest of a longer line that wrapped and was erased is the end", () => {
  assert.equal(tailIsEnd(" ", "          "), true);
  assert.equal(tailIsEnd("      ", "   "), true);
  assert.equal(tailIsEnd("      ", "   x"), false);
});
