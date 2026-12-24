// What every part of the self-test uses: the steps and their result, waiting, and reading the page.
// Only in a build with the self-test (`__KS_SELFTEST__`, vite.config.ts; specs/self-test.md).

import { invoke } from "@tauri-apps/api/core";
import { app } from "./app.ts";
import { errorText } from "./i18n.ts";
import { bufferText, describePane, paneState, shellReady, type PaneState } from "./selftestPanes.ts";
import { api } from "./tauri.ts";
import { isHindi } from "./selftestText.ts";

export interface Begin {
  /** The sandbox folder: the only place where anything can be deleted, as a shell takes it. */
  files: string;
  /** The random id in the name of everything made there. */
  id: string;
  home: string;
}

/** The self-test's own commands (src-tauri/src/selftest/mod.rs). */
export const rust = {
  begin: () => invoke<Begin | null>("selftest_begin"),
  uptime: () => invoke<number>("selftest_uptime"),
  progress: (step: string) => invoke<void>("selftest_progress", { step }),
  step: (step: string) => invoke<void>("selftest_step", { step }),
  note: (text: string) => invoke<void>("selftest_note", { text }),
  finish: (failed: [string, string] | null) => invoke<void>("selftest_finish", { failed }),
  prepare: (entries: [string, "dir" | "file"][]) => invoke<void>("selftest_prepare", { entries }),
  exists: (rel: string) => invoke<boolean>("selftest_exists", { rel }),
  platform: () => invoke<string>("selftest_platform"),
  startupConfirmed: () => invoke<boolean>("selftest_startup_confirmed"),
  resize: (width: number, height: number) => invoke<void>("selftest_resize", { width, height }),
};

export class StepError extends Error {
  readonly step: string;
  constructor(step: string, cause: unknown) {
    super(errorText(cause));
    this.step = step;
  }
}

/** Runs one step: a heartbeat when it starts, its id in the result line when it passed. */
export async function step<T>(id: string, run: () => Promise<T>): Promise<T> {
  await rust.progress(id);
  let value: T;
  try {
    value = await run();
  } catch (e) {
    throw e instanceof StepError ? e : new StepError(id, e);
  }
  await rust.step(id);
  return value;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until(what: string, ok: () => boolean | Promise<boolean>, ms = 15000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ok()) return;
    await sleep(60);
  }
  throw new Error(`timed out: ${what}`);
}

export function fail(msg: string): never {
  throw new Error(msg);
}

/** Fails with the first few of `problems`, if there are any. */
export function none(problems: string[]): void {
  if (problems.length) fail(problems.slice(0, 6).join("; "));
}

/** The pane whose state and screen a failure reports. */
let watched = "";
export function watchPane(id: string): void {
  watched = id;
}
export function watchedPane(): string {
  return watched;
}

export function screenText(id: string): string {
  const s = app.sessions.get(id);
  if (!s) return "";
  return bufferText(s.term);
}

/** Waits until every one of these panes has a shell that waits for a command; a failure names each pane's state. */
export async function shellsReady(what: string, ids: string[], ms: number): Promise<void> {
  let panes: PaneState[] = [];
  const look = async () => {
    const open = ids.map((id) => app.sessions.get(id) ?? fail(`${what}: pane ${id} is gone`));
    // The rule that decides whether closing or updating asks (FG-028), not one of the self-test's own.
    const busy = await api.busy(open.flatMap((s) => s.ptyId ?? [])).catch(() => null);
    panes = open.map((s) => paneState(s, s.ptyId === null || !busy ? null : busy.includes(s.ptyId)));
    return panes.every(shellReady);
  };
  await until(what, look, ms).catch((e) => fail(`${errorText(e)}: ${panes.map(describePane).join("; ")}`));
}

export const find = (selector: string, root: ParentNode = document): HTMLElement => root.querySelector<HTMLElement>(selector) ?? fail(`no ${selector} on the page`);

export function inside(inner: DOMRect, outer: DOMRect, slack = 1): boolean {
  return inner.left >= outer.left - slack && inner.right <= outer.right + slack && inner.top >= outer.top - slack && inner.bottom <= outer.bottom + slack;
}

export const windowRect = () => new DOMRect(0, 0, innerWidth, innerHeight);

/** An element's own text, without its children's. */
function ownText(el: Element): string {
  return [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join("").trim();
}

/** Everything a person or a screen reader reads in `root`, except the terminals. */
export function shownTexts(root: Element): string[] {
  const out: string[] = [];
  for (const el of [root, ...root.querySelectorAll("*")]) {
    if (el.closest(".pane-host")) continue;
    out.push(ownText(el), ...["aria-label", "title", "placeholder"].map((a) => el.getAttribute(a) ?? ""));
  }
  return out.filter(Boolean);
}

/** Hindi texts in `root` that do not fit their box: cut off, or running out of it. */
export function clippedHindi(root: Element): string[] {
  const problems: string[] = [];
  for (const el of root.querySelectorAll<HTMLElement>("*")) {
    const text = ownText(el);
    if (!isHindi(text) || !el.clientWidth || !el.clientHeight) continue; // inline boxes have no size of their own
    const css = getComputedStyle(el);
    const scrolls = (v: string) => v === "auto" || v === "scroll";
    const wide = el.scrollWidth > el.clientWidth + 1 && !scrolls(css.overflowX);
    const tall = el.scrollHeight > el.clientHeight + 1 && (css.overflowY === "hidden" || css.overflowY === "clip");
    if (wide || tall) problems.push(`clipped Hindi in <${el.tagName.toLowerCase()} class="${el.className}"> ${el.scrollWidth}x${el.scrollHeight} in ${el.clientWidth}x${el.clientHeight}: "${text.slice(0, 40)}"`);
  }
  return problems;
}
