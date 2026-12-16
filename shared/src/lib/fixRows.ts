// What one line of the fix-it drop-down says it would do (D50). Pure (no translation here: the
// component looks the keys up), so the delete rows' "what they remove" text is tested.

import type { FixRow } from "./app.ts";
import type { CommandClass } from "./spaceFix.ts";

export interface FixRowPart {
  key: "fix.keep" | "fix.deleteFolder" | "fix.deleteFile" | "fix.grepPattern" | "fix.grepFile" | "fix.name";
  name: string;
}

export function fixRowParts(row: FixRow, cls: CommandClass): FixRowPart[] {
  if (row.kind === "keep") return [{ key: "fix.keep", name: "" }];
  return row.targets.map((x): FixRowPart => {
    if (cls === "delete") return { key: x.kind === "dir" ? "fix.deleteFolder" : "fix.deleteFile", name: x.name };
    if (cls === "grep") return { key: x.role === "pattern" ? "fix.grepPattern" : "fix.grepFile", name: x.name };
    return { key: "fix.name", name: x.name };
  });
}

/** The drop-down's selected line after an arrow key; wraps around. */
export function nextFixSelection(selected: number, count: number, delta: number): number {
  return count <= 0 ? 0 : (((selected + delta) % count) + count) % count;
}
