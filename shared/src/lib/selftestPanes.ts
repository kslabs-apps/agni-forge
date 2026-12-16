// When a pane's shell is ready, and what to say when it is not: kept apart from the page so it can be
// tested (test/selftestPanes.test.ts). Only in a build with the self-test.

import type { Session } from "./session.ts";

export interface PaneState {
  profile: string;
  ptyId: number | null;
  exited: boolean;
  hasOutput: boolean;
  /** The shell tells the app when its prompt is there (OSC 133); without that `atPrompt` is never true. */
  marksPrompt: boolean;
  atPrompt: boolean;
  /** A program runs in it: Rust's rule, the one closing and updating ask by (FG-028). `null`: not known. */
  busy: boolean | null;
  cwd: string;
  size: string;
  screen: string;
}

/** Whether a profile's shell gets the app's shell integration (src-tauri/src/integration.rs, `shell_of`). Command Prompt gets none (FG-024). */
export function marksPrompt(program: string, shellIntegration: boolean): boolean {
  const stem = (program.split(/[\\/]/).at(-1) ?? "").toLowerCase().replace(/\.exe$/, "");
  return shellIntegration && ["zsh", "bash", "fish", "pwsh", "powershell"].includes(stem);
}

/** The text of a pane's terminal, a row per line. */
export function bufferText(term: Session["term"]): string {
  const b = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? "");
  return lines.join("\n");
}

export function paneState(s: Session, busy: boolean | null): PaneState {
  return {
    profile: s.profile.id,
    ptyId: s.ptyId,
    exited: s.exited,
    hasOutput: s.hasOutput,
    marksPrompt: marksPrompt(s.profile.program, s.profile.shellIntegration),
    atPrompt: s.atPrompt,
    busy,
    cwd: s.cwd,
    size: `${s.term.cols}x${s.term.rows}`,
    screen: bufferText(s.term),
  };
}

/** A narrow pane breaks a line anywhere, also at a blank that then no longer shows. */
export const unbroken = (text: string): string => text.replace(/\s+/g, "").toLowerCase();

/**
 * The shell waits for a command. One with the integration says so; Command Prompt cannot, so there the
 * last thing on the screen is its prompt (`<folder>>`) and no program runs in it.
 */
export function shellReady(p: PaneState): boolean {
  if (p.ptyId === null || p.exited) return false;
  if (p.marksPrompt) return p.atPrompt;
  return p.busy === false && p.cwd !== "" && unbroken(p.screen).endsWith(unbroken(`${p.cwd}>`));
}

/** One pane in a failure's text, short: the result line holds 1000 characters. */
export function describePane(p: PaneState): string {
  const prompt = p.marksPrompt ? `atPrompt=${p.atPrompt}` : "no prompt marks";
  return `${p.profile}: ${shellReady(p) ? "ready" : "NOT ready"} pty=${p.ptyId} exited=${p.exited} output=${p.hasOutput} ${prompt} busy=${p.busy ?? "?"} ${p.size} "${p.screen.trimEnd().split("\n").at(-1)?.slice(-40) ?? ""}"`;
}
