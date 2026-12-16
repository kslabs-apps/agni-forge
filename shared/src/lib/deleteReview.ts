// The decision behind the delete confirmation (D51), as pure functions so every "ask, do not guess"
// case is tested. Enter on a line is reviewed here: let it run (`pass`), look the target up (`plan`),
// or ask without knowing what it deletes (`unresolved`).

import { analyzeDeleteLine } from "./deleteCommand.ts";
import type { ShellKind } from "./shellQuote.ts";

/** A delete Agni Forge suggested and typed into the prompt: the exact text and the folder it was for. */
export interface ArmedDelete {
  inserted: string;
  cwd: string;
}

export interface ReviewInput {
  line: string;
  shell: ShellKind;
  armed: ArmedDelete | null;
  /** The Settings switch "Also confirm deletes I type". */
  typedOn: boolean;
  /** The folder the shell reports ("" when unknown). */
  cwd: string;
  /** A program is running in front of the shell: a nested shell, ssh, a container, ... */
  nested: boolean;
  /** The cursor is at the end of the line (the line read is the whole line). */
  atEnd: boolean;
}

export type Review =
  | { kind: "pass" }
  | { kind: "plan"; target: string; suggested: boolean; recursive: boolean }
  | { kind: "unresolved"; reason: string };

export function reviewDeleteLine(i: ReviewInput): Review {
  const a = analyzeDeleteLine(i.line, i.shell);
  if (!a) {
    // The exact line Agni Forge typed is never let through unread.
    if (i.armed && i.line === i.armed.inserted) return { kind: "unresolved", reason: "unreadable" };
    return { kind: "pass" };
  }
  if (!i.armed && !i.typedOn) return { kind: "pass" };
  const suggested = !!i.armed && i.line === i.armed.inserted;
  let reason: string | null = null;
  if (i.nested) reason = "nested";
  else if (!i.atEnd) reason = "edited";
  else if (!i.cwd) reason = "folder";
  else if (i.armed && i.line !== i.armed.inserted) reason = "changed";
  else if (i.armed && i.armed.cwd !== i.cwd) reason = "folder";
  else if (!a.target) reason = a.reason ?? "none";
  if (reason) {
    // A typed line that is not a folder-style delete and cannot be read runs as in any terminal.
    if (!i.armed && !a.recursive) return { kind: "pass" };
    return { kind: "unresolved", reason };
  }
  return { kind: "plan", target: a.target as string, suggested, recursive: a.recursive };
}

export type PlanOutcome = { ok: true; kind: "dir" | "file" | "symlink" } | { ok: false; code: string };

export type AfterPlan = { kind: "pass" } | { kind: "resolved" } | { kind: "unresolved"; reason: string };

/** What to do once the lookup of the single target came back. */
export function reviewAfterPlan(o: PlanOutcome, suggested: boolean, recursive: boolean): AfterPlan {
  if (o.ok) {
    if (suggested || o.kind === "dir") return { kind: "resolved" };
    return { kind: "pass" }; // a typed delete of a file or a link: as in any terminal
  }
  // A folder Agni Forge will not trash is not refused (the person's command is theirs): it is asked about,
  // without Trash. Our lookup can differ from what the shell sees, so a recursive delete that is not
  // found here is asked about too.
  if (o.code === "error.deleteProtected") return { kind: "unresolved", reason: "protected" };
  if (o.code === "error.deleteNotFound") return suggested || recursive ? { kind: "unresolved", reason: "notFound" } : { kind: "pass" };
  return suggested || recursive ? { kind: "unresolved", reason: "unsafe" } : { kind: "pass" };
}

/** The bytes that erase `line` from the prompt (the cursor is at its end). */
export function eraseLineBytes(line: string): string {
  return "\x7f".repeat([...line].length);
}

/** Enter in any of its forms: Enter, Ctrl+J, Ctrl+M. */
export function isEnterKey(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): boolean {
  return e.key === "Enter" || (e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "j" || e.key === "m"));
}
