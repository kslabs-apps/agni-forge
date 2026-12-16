import { test } from "node:test";
import assert from "node:assert/strict";
import {
  blockOutputLineCount,
  findErrorAnchorOffsets,
  findErrorLineOffset,
  formatDuration,
  jumpBlockTarget,
  pickNextErrorAnchor,
  shouldAutoFoldBlock,
  summarizeBlockLines,
  type BlockRecord,
} from "../src/lib/blocks.ts";

test("findErrorLineOffset locates compiler, Rust, Python and test failures", () => {
  assert.equal(findErrorLineOffset(["Compiling app", "error[E0425]: cannot find value", "help: try"]), 1);
  assert.equal(findErrorLineOffset(["running 5 tests", "test auth ... FAILED"]), 1);
  assert.equal(findErrorLineOffset(["Traceback (most recent call last):", "  File \"a.py\", line 4"]), 0);
  assert.equal(findErrorLineOffset(["all good", "ok 25 passed"]), -1);
});

test("findErrorAnchorOffsets resolves diagnostic error anchor lines inside failed blocks", () => {
  const rustOut = [
    "Compiling ks-forge v0.4.0",
    "error[E0425]: cannot find value `x`",
    " --> src/fs_tree.rs:178:46",
    "  |",
    "error[E0308]: mismatched types",
    " --> src/wins.rs:42:9",
  ];
  assert.deepEqual(findErrorAnchorOffsets(rustOut), [2, 5]);

  const tsOut = [
    "src/App.tsx(42,10): error TS2304: Cannot find name",
    "src/lib/app.ts:12:3 - error TS2322: Type mismatch",
  ];
  assert.deepEqual(findErrorAnchorOffsets(tsOut), [0, 1]);
});

test("pickNextErrorAnchor steps cleanly forward and backward across anchors", () => {
  const anchors = [10, 25, 80];
  // First jump from top=0 -> 10
  assert.equal(pickNextErrorAnchor(anchors, 0, null, null, 1), 10);
  // Consecutive next jumps even when viewport is clamped at bottom (say viewportY=60 for all of them)
  assert.equal(pickNextErrorAnchor(anchors, 60, 10, 60, 1), 25);
  assert.equal(pickNextErrorAnchor(anchors, 60, 25, 60, 1), 80);
  assert.equal(pickNextErrorAnchor(anchors, 60, 80, 60, 1), null);
  assert.equal(pickNextErrorAnchor(anchors, 60, 80, 60, -1), 25);
  // After manual scroll to line 50, prevError picks 25 and nextError picks 80
  assert.equal(pickNextErrorAnchor(anchors, 50, 10, 8, -1), 25);
  assert.equal(pickNextErrorAnchor(anchors, 50, 10, 8, 1), 80);
  // Short buffer (viewportTop=0) with failed block above cursorLine=22 still finds latest error on prevError
  assert.equal(pickNextErrorAnchor([18], 0, null, null, -1, 22), 18);
  assert.equal(pickNextErrorAnchor([18], 0, 18, 0, -1, 22), null);
});

test("fold threshold, line count, summary and block jumping work across long/folded blocks", () => {
  assert.equal(blockOutputLineCount(10, 95), 85);
  assert.equal(shouldAutoFoldBlock(85, 80), true);
  assert.equal(shouldAutoFoldBlock(79, 80), false);
  assert.equal(shouldAutoFoldBlock(500, 0), false);

  const summary = summarizeBlockLines(["line 1", "", "line 2", "line 3", "line 4", "tail line"]);
  assert.deepEqual(summary.head, ["line 1", "line 2"]);
  assert.deepEqual(summary.tail, ["tail line"]);
  assert.equal(summary.hiddenCount, 3);

  const mk = (id: string, promptLine: number, endLine: number, folded: boolean): BlockRecord => ({
    id,
    command: id,
    cwd: "/repo",
    promptLine,
    inputLine: promptLine,
    inputCol: 2,
    outputLine: promptLine + 1,
    endLine,
    lineCount: endLine - (promptLine + 1),
    folded,
    startedAt: 1,
    finishedAt: 2,
    exitCode: 0,
    errorLine: null,
    errorAnchors: [],
  });
  const list = [mk("b1", 5, 120, true), mk("b2", 122, 130, false)];
  assert.equal(jumpBlockTarget(list, 5, 1)?.id, "b2");
  assert.equal(jumpBlockTarget(list, 122, -1)?.id, "b1");
});

test("formatDuration renders ms, seconds and minutes cleanly", () => {
  assert.equal(formatDuration(85), "85 ms");
  assert.equal(formatDuration(1450), "1.5 s");
  assert.equal(formatDuration(14_200), "14 s");
  assert.equal(formatDuration(125_000), "2m 5s");
});
