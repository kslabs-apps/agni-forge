// Interactive Command Blocks (built on OSC 133 A/B/C/D + OSC 633;E shell integration):
// tracks each command's start/output/end lines, CWD, exit code, duration, fold state,
// and matching diagnostic/error anchor lines.

import { hasDiagnosticLink } from "./diagnostics.ts";

export interface BlockRecord {
  id: string;
  command: string;
  cwd: string;
  promptLine: number;
  inputLine: number;
  inputCol: number;
  outputLine: number;
  endLine: number;
  lineCount: number;
  folded: boolean;
  startedAt: number;
  finishedAt: number;
  exitCode: number | null;
  errorLine: number | null;
  errorAnchors: number[];
}

const ERROR_LINE_RE =
  /(^|\s)(error(\[E\d+\])?:|fatal:|panic|panicked at|FAIL\b|FAILED\b|Traceback \(most recent call last\)|Exception:|SyntaxError:|TypeError:|ReferenceError:|AssertionError:|npm error|ERR!)/i;

/** Computes the output line count of a command block cleanly. */
export function blockOutputLineCount(outputLine: number, endLine: number): number {
  return Math.max(0, endLine - outputLine);
}

/** True when a completed block meets or exceeds the configured fold threshold (0 disables auto-fold). */
export function shouldAutoFoldBlock(lineCount: number, threshold: number): boolean {
  return threshold > 0 && lineCount >= threshold;
}

/** Scans output lines of a command block and returns the first likely error line offset, or -1. */
export function findErrorLineOffset(lines: string[]): number {
  for (let i = 0; i < lines.length; i++) {
    if (ERROR_LINE_RE.test(lines[i])) return i;
  }
  for (let i = 0; i < lines.length; i++) {
    if (hasDiagnosticLink(lines[i])) return i;
  }
  return -1;
}

/**
 * Scans a failed block's output lines and returns sorted unique 0-based anchor offsets
 * pointing directly at diagnostic (`file:line:col`) or error lines. When an error header
 * (e.g. Rust `error[E0425]`, Python `Traceback`) is immediately followed within 2 lines by
 * a diagnostic file location, the anchor resolves directly to that diagnostic line.
 */
export function findErrorAnchorOffsets(lines: string[]): number[] {
  const anchors: number[] = [];
  const pushUnique = (idx: number) => {
    if (anchors.length === 0 || anchors[anchors.length - 1] !== idx) anchors.push(idx);
  };
  let i = 0;
  while (i < lines.length) {
    const isErr = ERROR_LINE_RE.test(lines[i]);
    const isDiag = hasDiagnosticLink(lines[i]);
    if (isErr && !isDiag) {
      let pairedDiag = -1;
      for (let j = i + 1; j <= Math.min(lines.length - 1, i + 2); j++) {
        if (ERROR_LINE_RE.test(lines[j])) break;
        if (hasDiagnosticLink(lines[j])) {
          pairedDiag = j;
          break;
        }
      }
      if (pairedDiag >= 0) {
        pushUnique(pairedDiag);
        i = pairedDiag + 1;
        continue;
      }
      pushUnique(i);
    } else if (isDiag || isErr) {
      pushUnique(i);
    }
    i++;
  }
  return anchors;
}

/**
 * Selects the next or previous error anchor line across failed blocks, avoiding stalls on
 * clamped viewports and finding errors above the active prompt when at the bottom of scrollback.
 */
export function pickNextErrorAnchor(
  anchors: readonly number[],
  viewportTop: number,
  lastAnchor: number | null,
  lastViewportY: number | null,
  dir: -1 | 1,
  cursorLine?: number,
): number | null {
  if (anchors.length === 0) return null;
  if (lastAnchor !== null && lastViewportY === viewportTop) {
    const idx = anchors.indexOf(lastAnchor);
    if (idx >= 0) {
      const nextIdx = idx + dir;
      return nextIdx >= 0 && nextIdx < anchors.length ? anchors[nextIdx] : null;
    }
  }
  if (dir > 0) {
    const after = anchors.find((a) => a > viewportTop);
    if (after !== undefined) return after;
    return viewportTop === 0 && anchors[0] === 0 && lastAnchor !== 0 ? 0 : null;
  }
  for (let i = anchors.length - 1; i >= 0; i--) {
    if (anchors[i] < viewportTop) return anchors[i];
  }
  // When already near the top/bottom of a short buffer (viewportTop === 0 or cursor below last error),
  // `prevError` should jump to the most recent error above the cursor rather than returning null.
  if (cursorLine !== undefined) {
    for (let i = anchors.length - 1; i >= 0; i--) {
      if (anchors[i] <= cursorLine) return anchors[i];
    }
  }
  return null;
}

/** Picks a compact preview slice (head + tail lines) for a collapsed command block summary. */
export function summarizeBlockLines(
  lines: readonly string[],
  maxHead = 2,
  maxTail = 1,
): { head: string[]; tail: string[]; hiddenCount: number } {
  const nonEmpty = lines.map((l) => l.trimEnd()).filter((l) => l.trim().length > 0);
  if (nonEmpty.length <= maxHead + maxTail) {
    return { head: nonEmpty, tail: [], hiddenCount: Math.max(0, lines.length - nonEmpty.length) };
  }
  const head = nonEmpty.slice(0, maxHead);
  const tail = maxTail > 0 ? nonEmpty.slice(-maxTail) : [];
  const hiddenCount = Math.max(0, lines.length - head.length - tail.length);
  return { head, tail, hiddenCount };
}

/** Picks the target block when stepping across blocks (skipping cleanly across folded/long bodies). */
export function jumpBlockTarget(
  blocks: readonly BlockRecord[],
  viewportTop: number,
  dir: -1 | 1,
): BlockRecord | null {
  if (blocks.length === 0) return null;
  if (dir > 0) {
    return blocks.find((b) => b.promptLine > viewportTop) ?? null;
  }
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].promptLine < viewportTop) return blocks[i];
  }
  return null;
}

/** Formats command execution duration compactly ("42 ms", "1.4 s", "2m 15s"). */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return ms < 10_000 ? `${(Math.round(ms / 100) / 10).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}
