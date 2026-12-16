import { test } from "node:test";
import assert from "node:assert/strict";
import { tokenizeLine } from "../src/lib/syntaxTint.ts";

test("tokenizeLine highlights keywords, types, strings, numbers and comments", () => {
  const rs = tokenizeLine('pub fn count(v: Vec<u32>) -> usize { 42 } // done', "rs");
  assert.ok(rs.some((t) => t.kind === "keyword" && t.text === "pub"));
  assert.ok(rs.some((t) => t.kind === "type" && t.text === "Vec"));
  assert.ok(rs.some((t) => t.kind === "number" && t.text === "42"));
  assert.ok(rs.some((t) => t.kind === "comment" && t.text === "// done"));

  const json = tokenizeLine('  "name": "ks-forge", "ok": true', "json");
  assert.ok(json.some((t) => t.kind === "keyword" && t.text === '"name"'));
  assert.ok(json.some((t) => t.kind === "string" && t.text === '"ks-forge"'));
  assert.ok(json.some((t) => t.kind === "keyword" && t.text === "true"));
});
