// The gate in front of the PTY write for a pane that has a suggested delete typed into it (D51), as a
// pure state machine. The invariant: once Agni Forge has typed a suggested delete, NO input that would
// make the shell run the line gets through without the confirmation, and when the state is unclear it
// holds and asks. Every route that can run a line (Enter, Ctrl+J, Ctrl+M, Ctrl+O, a paste or typed text
// holding a line break, broadcast input) ends in `write`, so the gate lives in one place.

import { analyzeDeleteLine } from "./deleteCommand.ts";
import { reviewDeleteLine } from "./deleteReview.ts";
import { commandClass } from "./spaceFix.ts";
import type { ShellKind } from "./shellQuote.ts";

/** How long a held Enter waits for the typed line to show up before Agni Forge asks anyway. */
export const ECHO_WAIT_MS = 700;

/** Data that can make a shell run its line: CR, LF (also inside a paste), Ctrl+O and the coded Enter keys. */
const RUNS_LINE = /[\r\n\x0f]|\x1bOM|\x1b\[13(?:;\d+)?u/;

/** A paste the shell asked to have wrapped: its line breaks do not run anything, the next Enter does. */
const WRAPPED_PASTE = /^\x1b\[200~[^\x1b]*\x1b\[201~$/;

/** The character that, right before a line break, continues the command on the next line. */
const CONTINUES: Record<ShellKind, RegExp> = { posix: /\\\r?\n|\\\r/g, powershell: /`\r?\n|`\r/g, cmd: /\^\r?\n|\^\r/g };

/**
 * Input that brings its own recursive delete and the line break that runs it (a paste into a shell
 * without wrapped pastes, a workflow, Enter right behind a paste): the prompt has not shown that text
 * yet, so it is read from the data. `early` is what was sent before and is not on the prompt either.
 */
function bringsDelete(data: string, early: string, c: GuardContext): boolean {
  const all = (early + data).replace(/\x1b\[20[01]~/g, "").replace(CONTINUES[c.shell], " ");
  const lines = all.split(RUNS_LINE);
  lines.pop(); // not run: nothing follows it
  return lines.some((raw, i) => {
    const text = raw.replace(/[\x00-\x1f\x7f]/g, "");
    if (!text.trim()) return false;
    return [text, ...(i === 0 ? [c.reading + text + c.rest] : [])].some((l) => !l.trimStart().startsWith("#") && analyzeDeleteLine(l, c.shell)?.recursive === true);
  });
}

/**
 * Whether a recursive delete stands behind a gap in the line. The console can draw a wrapped line twice, its
 * beginning and then the whole line a row further down (FG-034): the reading then starts with a piece of a word
 * that is no command, although Enter runs the delete. Asking once too often is the safe side.
 */
function deleteBehindGap(line: string, shell: ShellKind): boolean {
  return [...line.matchAll(/\S\s{2,}(?=\S)/g)].some((m) => analyzeDeleteLine(line.slice(m.index + m[0].length), shell)?.recursive === true);
}

export interface GuardContext {
  /** What the prompt reads right now (`getPromptInput`; "" also when it cannot be read). */
  reading: string;
  atEnd: boolean;
  /** What follows the cursor on the line ("" at the end): Enter runs it too, wherever the cursor is. */
  rest: string;
  /** The prompt can be read, so a reading of "" means an empty line (not a tall input or a lost marker). */
  readable: boolean;
  /** At a prompt of the normal screen (not inside a program). */
  atPrompt: boolean;
  cwd: string;
  shell: ShellKind;
  /** Settings: "Also confirm deletes I type". */
  typedOn: boolean;
  now: number;
}

export type GuardAction =
  /** Let the data through. */
  | { kind: "allow" }
  /** Drop it; a review or confirmation is already in front of the person. */
  | { kind: "hold" }
  /** Drop it and say so: it holds a delete and the line break that would run it. */
  | { kind: "refuse" }
  /** Drop it; look at the line again when the echo arrives or the time is up (`tick`). */
  | { kind: "wait" }
  /** Drop it and review `line` now. `forced` names why it cannot be read (`unclear`, `echo`). */
  | { kind: "review"; line: string; forced?: string };

interface Armed {
  inserted: string;
  cwd: string;
  /** The prompt has read exactly `inserted` at least once. */
  seen: boolean;
  /** A line break was held at this time while the line had not shown up yet. */
  pendingSince: number | null;
  /** A line break was held at this time because the line read as empty (cleared, or being redrawn). */
  emptySince: number | null;
}

export class DeleteGuard {
  armed: Armed | null = null;
  /** A review or its confirmation is open for this pane. */
  busy = false;
  /** Text sent to a prompt that has not shown it yet. */
  private early = { text: "", reading: "", at: 0 };

  arm(inserted: string, cwd: string): void {
    this.armed = { inserted, cwd, seen: false, pendingSince: null, emptySince: null };
  }

  /**
   * The command started or ended: the suggestion is over. Never on a new-prompt mark: PowerShell sends
   * it again whenever it redraws the prompt, with the line still typed.
   */
  disarm(): void {
    this.armed = null;
  }

  /** The prompt was read. A reading of "" never disarms (it also means "could not read"). */
  lineRead(line: string): GuardAction {
    const a = this.armed;
    if (!a || line !== a.inserted) return { kind: "allow" };
    a.seen = true;
    if (a.pendingSince !== null || a.emptySince !== null) {
      a.pendingSince = null;
      a.emptySince = null;
      return { kind: "review", line };
    }
    return { kind: "allow" };
  }

  /** Time passed: a held Enter that has waited long enough is reviewed, or forgotten at a line that stayed empty. */
  tick(c: GuardContext): GuardAction {
    const a = this.armed;
    if (!a || this.busy) return { kind: "allow" };
    if (a.pendingSince !== null && c.now - a.pendingSince >= ECHO_WAIT_MS) {
      a.pendingSince = null;
      return { kind: "review", line: "", forced: "echo" };
    }
    if (a.emptySince !== null && c.now - a.emptySince >= ECHO_WAIT_MS) {
      a.emptySince = null;
      // Something else is being typed by now: that Enter was not for it.
      if (c.reading !== "") return { kind: "allow" };
      if (!c.atEnd) return { kind: "review", line: "", forced: "unclear" };
      if (!c.readable) return { kind: "review", line: "", forced: "unclear" };
      this.armed = null; // the person cleared the line: nothing is left to confirm
    }
    return { kind: "allow" };
  }

  write(data: string, c: GuardContext): GuardAction {
    // Ctrl+C drops the line in every shell. Before the echo it may race the typed text, so it stays armed.
    if (data === "\x03" && this.armed?.seen) this.armed = null;
    const early = this.early.reading === c.reading && c.now - this.early.at < ECHO_WAIT_MS ? this.early.text : "";
    if (!RUNS_LINE.test(data) || WRAPPED_PASTE.test(data)) {
      this.early = { text: early + data, reading: c.reading, at: c.now };
      if (!RUNS_LINE.test(data)) return { kind: "allow" };
    } else this.early = { text: "", reading: "", at: 0 };
    if (this.busy) return { kind: "hold" };
    const a = this.armed;
    if (a) {
      if (!a.seen) {
        if (c.reading === a.inserted) a.seen = true;
        else {
          a.pendingSince ??= c.now;
          return { kind: "wait" };
        }
      }
      const r = c.reading;
      if (r === a.inserted) return { kind: "review", line: r };
      // The cursor is inside the line: the reading is only a part of what Enter runs.
      if (!c.atEnd) return { kind: "review", line: r, forced: "unclear" };
      if (r === "") {
        if (!c.readable) return { kind: "review", line: r, forced: "unclear" };
        a.emptySince ??= c.now;
        return { kind: "wait" };
      }
      if (analyzeDeleteLine(r, c.shell)) return { kind: "review", line: r };
      if (a.inserted.startsWith(r)) return { kind: "review", line: r, forced: "unclear" };
      if (commandClass(r, c.shell) === "delete") return { kind: "review", line: r, forced: "unreadable" };
      if (deleteBehindGap(r, c.shell)) return { kind: "review", line: r, forced: "unclear" };
      // Another command was typed in its place: the suggestion is over.
      this.armed = null;
      if (!WRAPPED_PASTE.test(data) && bringsDelete(data, early, c)) return { kind: "refuse" };
    }
    if (c.typedOn && c.atPrompt && !WRAPPED_PASTE.test(data) && bringsDelete(data, early, c)) return { kind: "refuse" };
    if (!c.typedOn || !c.atPrompt || !(c.reading + c.rest).trim()) return { kind: "allow" };
    if (!c.atEnd && analyzeDeleteLine(c.reading + c.rest, c.shell)) return { kind: "review", line: c.reading, forced: "unclear" };
    if (!analyzeDeleteLine(c.reading, c.shell) && deleteBehindGap(c.reading, c.shell)) return { kind: "review", line: c.reading, forced: "unclear" };
    const quick = reviewDeleteLine({ line: c.reading, shell: c.shell, armed: null, typedOn: true, cwd: c.cwd, nested: false, atEnd: c.atEnd });
    return quick.kind === "pass" ? { kind: "allow" } : { kind: "review", line: c.reading };
  }
}

/** What a pane gives its gate: the prompt, the clock, a timer and the way to start a review. */
export interface GateHost {
  context(): Omit<GuardContext, "now">;
  now(): number;
  /** Runs `fn` once after `ms` (a held Enter waits for the echo this long). */
  schedule(ms: number, fn: () => void): void;
  /** Tells the person that input holding a delete and its line break was held back. */
  refused(): void;
  /** Starts the review of `line`; it ends with `PaneGate.finishReview`. */
  startReview(line: string, forced: string | null): void;
}

/**
 * One pane's gate: `input` is called with everything about to be written to the shell and answers
 * whether it may go through; `reading` is called whenever the prompt line was read. Everything the app
 * does for the gate is a host callback, so the whole arm / hold / review / release flow is testable.
 */
export class PaneGate {
  readonly guard = new DeleteGuard();

  private readonly host: GateHost;

  constructor(host: GateHost) {
    this.host = host;
  }

  /** True when the data may go through to the shell. */
  input(data: string): boolean {
    return this.apply(this.guard.write(data, { ...this.host.context(), now: this.host.now() }));
  }

  reading(line: string): void {
    this.apply(this.guard.lineRead(line));
  }

  /** The review ended without a confirmation left open (it released the line or nothing was asked). */
  finishReview(): void {
    this.guard.busy = false;
  }

  private apply(act: GuardAction): boolean {
    if (act.kind === "allow") return true;
    if (act.kind === "wait") {
      this.host.schedule(ECHO_WAIT_MS + 30, () => {
        this.reading(this.host.context().reading);
        this.apply(this.guard.tick({ ...this.host.context(), now: this.host.now() }));
      });
    } else if (act.kind === "refuse") {
      this.host.refused();
    } else if (act.kind === "review") {
      this.guard.busy = true;
      this.host.startReview(act.line, act.forced ?? null);
    }
    return false;
  }
}
