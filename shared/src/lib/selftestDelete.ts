// The self-test's delete steps (FG-018): the fix-it drop-down, the delete confirmation, Trash, the
// paste gate, the "confirm deletes I type" setting, the narrow-pane popup and Hindi / light theme,
// all in the real window with the real shell, driven by DOM events (no clicks by computer use).
//
// SAFETY (the steps really delete): this runs only inside `runSelfTest`, which needs the app's
// self-test mode. Every folder it deletes is made by Rust inside ONE new sandbox under the system
// temp folder (`selftest_fs.rs`); Rust refuses `delete_plan` and `delete_trash` for anything else
// (symlinks included), and the shell is only ever told to delete a folder of the sandbox, in a folder
// that is checked first to be the sandbox's own. The sandbox is removed with the result.

import commonEn from "ks-utility/lang/common/en.json";
import commonHi from "ks-utility/lang/common/hi.json";
import { app } from "./app.ts";
import { api } from "./tauri.ts";
import { t } from "./i18n.ts";
import appEn from "../locales/en.json";
import appHi from "../locales/hi.json";
import { shellKindForProfile } from "./shellQuote.ts";
import { clearLineKeys, pastedDelete, quotedDeleteCommand, splitDeleteCommand, type DeleteShell } from "./selftestCommands.ts";
import type { Session } from "./session.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(what: string, ok: () => boolean | Promise<boolean>, ms = 15000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ok()) return;
    await sleep(60);
  }
  throw new Error(`timed out: ${what}`);
}

function fail(msg: string): never {
  throw new Error(msg);
}

// ----- DOM helpers -----

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

function paneEl(paneId: string): HTMLElement {
  return (document.querySelector(`.pane[data-pane="${paneId}"]`) as HTMLElement | null) ?? fail(`no pane element for ${paneId}`);
}

function textarea(s: Session): HTMLTextAreaElement {
  return (s.element.querySelector("textarea.xterm-helper-textarea, textarea") as HTMLTextAreaElement | null) ?? fail("no terminal input");
}

const KEYS: Record<string, number> = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38 };

/** A key press as the browser delivers it to the terminal's input (xterm turns it into the bytes the shell gets). */
function press(s: Session, key: string, target: EventTarget = textarea(s)): void {
  const keyCode = KEYS[key] ?? 0;
  target.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, keyCode, which: keyCode, bubbles: true, cancelable: true }));
}

/** Pastes `text` as a paste event does; where the engine ignores the data of a constructed event, through `Session.paste` (the same code the event calls). */
async function pasteText(s: Session, text: string): Promise<string> {
  const dt = new DataTransfer();
  dt.setData("text/plain", text);
  const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
  if (ev.clipboardData?.getData("text/plain") === text) {
    textarea(s).dispatchEvent(ev);
    return "event";
  }
  await s.paste(text);
  return "Session.paste";
}

function confirmNow() {
  return app.state.deleteConfirm;
}

function confirmDialog(): HTMLElement | null {
  return document.querySelector(".delete-confirm");
}

function dialogButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>(".delete-confirm .dialog-buttons button")];
}

/** Elements of `root` whose text does not fit: scroll size beyond client size (also for ellipsis and clipping). */
function clippedText(root: Element, what: string): string[] {
  const problems: string[] = [];
  for (const el of [root, ...root.querySelectorAll("*")]) {
    const h = el as HTMLElement;
    if (!h.clientWidth || !h.clientHeight) continue; // inline boxes
    if (h.scrollWidth > h.clientWidth + 1 || h.scrollHeight > h.clientHeight + 1) {
      problems.push(`${what}: <${h.tagName.toLowerCase()} class="${h.className}"> scrolls ${h.scrollWidth}x${h.scrollHeight} in ${h.clientWidth}x${h.clientHeight}: "${(h.textContent ?? "").trim().slice(0, 40)}"`);
    }
  }
  return problems;
}

type Tpl = string | Record<string, string>;
const enText = (key: string): Tpl | undefined => (appEn as Record<string, Tpl>)[key] ?? (commonEn as Record<string, Tpl>)[key];
const hiText = (key: string): Tpl | undefined => (appHi as Record<string, Tpl>)[key] ?? (commonHi as Record<string, Tpl>)[key];

/** The literal pieces of a template around its `{placeholders}`, long enough to look for. */
const pieces = (tpl: string): string[] => tpl.split(/\{[^}]*\}/).map((x) => x.trim()).filter((x) => x.length >= 4);

/** The language file's text for `keys` shows in `root` in Hindi, and none of the English text does. */
function languageProblems(root: Element, keys: string[], what: string): string[] {
  const text = root.textContent ?? "";
  const problems: string[] = [];
  for (const k of keys) {
    const en = enText(k);
    const hi = hiText(k);
    if (typeof en !== "string" || typeof hi !== "string" || en === hi) continue;
    for (const p of pieces(hi)) if (!text.includes(p)) problems.push(`${what}: Hindi text of ${k} missing ("${p}")`);
    for (const p of pieces(en)) if (text.includes(p)) problems.push(`${what}: English text of ${k} left ("${p}")`);
  }
  return problems;
}

function inside(inner: DOMRect, outer: DOMRect, slack = 1): boolean {
  return inner.left >= outer.left - slack && inner.right <= outer.right + slack && inner.top >= outer.top - slack && inner.bottom <= outer.bottom + slack;
}

// ----- the flow -----

interface Ctx {
  root: string;
  id: string;
  platform: string;
  /** Rust-made folders deleted by a real "Move to Trash" or shell delete. */
  steps: (s: string) => void;
}

/** What each fixture folder holds: three files in two folders. */
const FILES = 3;
const FOLDERS = 1;

function fixtures(profile: string, names: string[]): [string, "dir" | "file"][] {
  const out: [string, "dir" | "file"][] = [[profile, "dir"]];
  for (const n of names) out.push([`${profile}/${n}/a.txt`, "file"], [`${profile}/${n}/sub/b.txt`, "file"], [`${profile}/${n}/sub/c.txt`, "file"]);
  return out;
}

/** The real shell is in the profile's folder inside the sandbox, and nowhere else: a check before anything is deleted. */
function assertInSandbox(ctx: Ctx, s: Session, profile: string): void {
  const want = norm(`${ctx.root}/${profile}`);
  const got = norm(s.cwd);
  if ((ctx.platform === "windows" ? got.toLowerCase() : got) !== (ctx.platform === "windows" ? want.toLowerCase() : want)) {
    fail(`refusing to delete: the shell is in ${s.cwd}, not the sandbox folder ${want}`);
  }
}

async function readyPrompt(s: Session): Promise<void> {
  await until("prompt ready", () => s.atPrompt && s.isPromptReadable() && s.getPromptInput() === "", 30000);
}

async function clearLine(s: Session, shell: DeleteShell): Promise<void> {
  await api.write(s.ptyId!, clearLineKeys(shell));
  await until("line cleared", () => s.getPromptInput() === "");
}

/** Types a split-path delete that fails (neither word is a file), and waits for the drop-down. */
async function failingSplit(s: Session, shell: DeleteShell, name: string): Promise<void> {
  await readyPrompt(s);
  await api.write(s.ptyId!, splitDeleteCommand(shell, name) + "\r");
  await until(
    `fix-it drop-down for ${name}`,
    () => {
      const h = app.state.fixHint;
      return !!h && h.paneId === s.id && h.rows.length > 0 && !!document.querySelector(`.pane[data-pane="${s.id}"] .ac-fix-menu`);
    },
    25000,
  ).catch((e: Error) => {
    const last = s.blocks.slice(-2).map((b) => `${JSON.stringify(b.command)}=>${b.exitCode} in ${JSON.stringify(b.cwd)}`).join(" ; ");
    const h = app.state.fixHint;
    fail(`${e.message}: hint ${h ? `rows ${h.rows.length} pane ${h.paneId === s.id}` : "none"}, blocks ${last}, prompt ${JSON.stringify(s.getPromptInput())}, atPrompt ${s.atPrompt}`);
  });
}

/** Picks the row that deletes `name` with the keyboard and checks that it only types. Returns its command. */
async function pickDeleteRow(s: Session, name: string): Promise<string> {
  const hint = app.state.fixHint ?? fail("no drop-down");
  const idx = hint.rows.findIndex((r) => r.kind === "reading" && r.targets.some((x) => x.name === name));
  if (idx < 0) fail(`no delete row for ${name}: ${hint.rows.map((r) => r.command).join(" | ")}`);
  const command = hint.rows[idx].command;
  const blocksBefore = s.blocks.length;
  for (let i = 0; i < idx; i++) press(s, "ArrowDown");
  await until("row selected", () => app.state.fixHint?.selected === idx);
  press(s, "Enter");
  await until("row typed into the prompt", () => s.getPromptInput() === command);
  await sleep(500);
  if (s.blocks.length !== blocksBefore || app.state.deleteConfirm) fail("choosing the delete row ran or reviewed something; it must only type");
  return command;
}

/** Enter at the prompt: the confirmation opens, with Cancel focused. */
async function enterAndConfirm(s: Session): Promise<void> {
  press(s, "Enter");
  await until("delete confirmation", () => !!app.state.deleteConfirm && !!confirmDialog());
  const cancel = dialogButtons()[0];
  await until("Cancel focused", () => document.activeElement === cancel);
  if ((cancel.textContent ?? "").trim() !== t("common.cancel")) fail(`first button is "${cancel.textContent}", not Cancel`);
}

async function noteNothingRan(s: Session, blocks: number, line: string, rel: string, what: string): Promise<void> {
  await sleep(400);
  if (app.state.deleteConfirm) fail(`${what}: the confirmation is still open`);
  if (!(await api.selftestExists(rel))) fail(`${what}: the folder is gone`);
  if (s.blocks.length !== blocks) fail(`${what}: the shell ran a command`);
  if (s.getPromptInput() !== line) fail(`${what}: the line left the prompt ("${s.getPromptInput()}")`);
}

function toastText(): string {
  return document.querySelector(".toast")?.textContent ?? "";
}

async function openTab(profile: string, cwd: string): Promise<{ tabId: string; s: Session }> {
  app.newTab(profile, cwd);
  const tabId = app.state.activeTab;
  const pane = app.tab!.active;
  await until("new tab shell", () => app.sessions.get(pane)?.ptyId != null);
  const s = app.sessions.get(pane)!;
  await until("new tab first prompt", () => !!s.cwd && s.atPrompt, 60000);
  return { tabId, s };
}

/** The delete flow in one shell. `full` adds the settings, narrow pane and Hindi / light steps. */
async function profileFlow(ctx: Ctx, profile: string, full: boolean): Promise<void> {
  const shell: DeleteShell = shellKindForProfile(profile) as DeleteShell;
  const id = ctx.id;
  const n = {
    trash: `KS Trash-${profile}-${id}`,
    perm: `KS Perm-${profile}-${id}`,
    sibling: `KS Sibling-${profile}-${id}`,
    paste: `KS Paste-${profile}-${id}`,
    typedOff: `KS TypedOff-${profile}-${id}`,
    typedOn: `KS TypedOn-${profile}-${id}`,
    lang: `KS Lang-${profile}-${id}`,
    pop: `KS Pop One-${profile}-${id}`,
  };
  await api.selftestPrepare(fixtures(profile, Object.values(n)));
  const rel = (name: string) => `${profile}/${name}`;
  const { tabId, s } = await openTab(profile, `${ctx.root}/${profile}`);
  const settingsBefore = { confirmPaste: app.state.settings.confirmPaste, confirmClose: app.state.settings.confirmClose };
  app.updateSettings({ confirmClose: false });
  try {
    assertInSandbox(ctx, s, profile);

    // 1. A failed delete on a folder with a space: the drop-down, "Keep as typed" first and chosen.
    await failingSplit(s, shell, n.trash);
    const hint = app.state.fixHint!;
    if (hint.rows[0].kind !== "keep" || hint.selected !== 0) fail("the drop-down does not start on Keep as typed");
    const menu = document.querySelector(`.pane[data-pane="${s.id}"] .ac-fix-menu`)!;
    const rows = [...menu.querySelectorAll(".ac-fix-row")];
    if (rows.length !== hint.rows.length) fail(`drop-down shows ${rows.length} rows, expected ${hint.rows.length}`);
    if (!(rows[0].textContent ?? "").includes(t("fix.keep")) || !rows[0].classList.contains("selected") || rows[0].getAttribute("aria-selected") !== "true") {
      fail("the first row is not Keep as typed and selected");
    }
    const failedBlocks = s.blocks.length;
    // Picking the delete row puts it in the prompt and runs nothing.
    const line = await pickDeleteRow(s, n.trash);
    if (s.blocks.length !== failedBlocks) fail("a command ran after the row was picked");

    // 2. Enter: the confirmation, Cancel focused, the counts right; then Cancel and Escape change nothing.
    await enterAndConfirm(s);
    const c = app.state.deleteConfirm!;
    if (c.mode !== "resolved" || !c.plan) fail(`confirmation is ${c.mode} (${c.reason})`);
    if (c.plan.files !== FILES || c.plan.folders !== FOLDERS || c.plan.kind !== "dir") fail(`counts ${c.plan.files} files, ${c.plan.folders} folders, ${c.plan.kind}`);
    if (norm(c.plan.path).toLowerCase() !== norm(`${ctx.root}/${rel(n.trash)}`).toLowerCase()) fail(`plan path ${c.plan.path}`);
    const dialogText = confirmDialog()!.textContent ?? "";
    const wantCounts = t("delete.contains", { files: t("delete.files", { count: FILES }), folders: t("delete.folders", { count: FOLDERS }) });
    if (!dialogText.includes(wantCounts)) fail(`dialog does not say "${wantCounts}"`);
    dialogButtons()[0].click();
    await until("Cancel closes", () => !app.state.deleteConfirm);
    await noteNothingRan(s, failedBlocks, line, rel(n.trash), "Cancel");
    await enterAndConfirm(s);
    press(s, "Escape", document.activeElement ?? document.body);
    await until("Escape closes", () => !app.state.deleteConfirm);
    await noteNothingRan(s, failedBlocks, line, rel(n.trash), "Escape");

    // 3. Move to Trash, through the app's own command: the folder is gone from its place.
    await enterAndConfirm(s);
    const trashLabel = t(ctx.platform === "windows" ? "delete.recycle" : "delete.trash");
    const trashBtn = dialogButtons().find((b) => (b.textContent ?? "").trim() === trashLabel) ?? fail(`no "${trashLabel}" button`);
    trashBtn.click();
    await until("folder moved away", async () => !(await api.selftestExists(rel(n.trash))), 20000);
    await until("trash message", () => toastText().includes(n.trash));
    await until("confirmation closed after trash", () => !app.state.deleteConfirm);
    if (!(await api.selftestExists(rel(n.sibling)))) fail("Trash took more than its target");
    await until("prompt line erased after Trash", () => s.getPromptInput() === "");

    // 4. Delete permanently: only the target goes; its sibling stays.
    assertInSandbox(ctx, s, profile);
    await failingSplit(s, shell, n.perm);
    await pickDeleteRow(s, n.perm);
    await enterAndConfirm(s);
    const permBtn = dialogButtons().find((b) => (b.textContent ?? "").trim() === t("delete.permanent")) ?? fail("no Delete permanently button");
    permBtn.click();
    await until("target deleted by the shell", async () => !(await api.selftestExists(rel(n.perm))), 20000);
    if (!(await api.selftestExists(rel(n.sibling)))) fail("Delete permanently removed the sibling");
    await readyPrompt(s);

    // 5. Pasted text that brings its own delete and a line break, after a suggestion, is refused.
    await failingSplit(s, shell, n.paste);
    await pickDeleteRow(s, n.paste);
    await clearLine(s, shell);
    s.typeText("echo ksforge-selftest");
    await until("other command typed", () => s.getPromptInput() === "echo ksforge-selftest");
    const wrappedBefore = s.term.modes.bracketedPasteMode;
    // The platform's own form: a shell that does not ask for wrapped pastes (Windows consoles, bash 3.2), so the paste carries its line break.
    s.term.write("\x1b[?2004l");
    await until("wrapped paste switched off", () => !s.term.modes.bracketedPasteMode, 3000);
    app.updateSettings({ confirmPaste: false });
    const blocksBeforePaste = s.blocks.length;
    const attack = pastedDelete(shell, `${ctx.root}/${rel(n.paste)}`);
    const route = await pasteText(s, attack);
    await until(`paste refused message (route ${route}, prompt "${s.getPromptInput().slice(0, 60)}", confirm ${app.state.deleteConfirm?.mode ?? "none"})`, () => toastText().includes(t("delete.pasteHeld")), 8000);
    await sleep(600);
    if (!(await api.selftestExists(rel(n.paste)))) fail("the pasted delete removed its target");
    if (s.blocks.length !== blocksBeforePaste) fail("the shell ran something after the paste");
    if (s.getPromptInput() !== "echo ksforge-selftest") fail(`the paste reached the prompt: "${s.getPromptInput()}"`);
    if (wrappedBefore) s.term.write("\x1b[?2004h");
    app.updateSettings({ confirmPaste: settingsBefore.confirmPaste });
    await clearLine(s, shell);
    ctx.steps(`delete flow [${profile}] ok (drop-down, Cancel focus, counts, Cancel, Escape, Trash, permanent, paste refused via ${route})`);

    if (!full) return;

    // 6. "Also confirm deletes I type": off runs a typed delete of a test folder, on asks.
    assertInSandbox(ctx, s, profile);
    app.updateSettings({ confirmTypedDeletes: false });
    s.typeText(quotedDeleteCommand(shell, n.typedOff));
    await until("typed delete in prompt", () => s.getPromptInput() === quotedDeleteCommand(shell, n.typedOff));
    press(s, "Enter");
    await until("typed delete ran with the setting off", async () => !(await api.selftestExists(rel(n.typedOff))), 20000);
    if (app.state.deleteConfirm) fail("the setting is off but a confirmation opened");
    await readyPrompt(s);
    app.updateSettings({ confirmTypedDeletes: true });
    const typedLine = quotedDeleteCommand(shell, n.typedOn);
    s.typeText(typedLine);
    await until("typed delete in prompt (on)", () => s.getPromptInput() === typedLine);
    const blocksTyped = s.blocks.length;
    await enterAndConfirm(s);
    const typed = confirmNow();
    if (typed?.mode !== "resolved") fail(`the typed delete's confirmation could not name the folder: ${typed?.reason}, rest "${typed?.rest}", cwd ${typed?.cwd}, cursor at end ${s.isCursorAtEndOfInput()}`);
    if (typed.plan?.name !== n.typedOn) fail(`the typed delete's confirmation names another folder: ${typed.plan?.name}`);
    dialogButtons()[0].click();
    await until("typed Cancel closes", () => !app.state.deleteConfirm);
    await noteNothingRan(s, blocksTyped, typedLine, rel(n.typedOn), "typed delete, setting on");
    await clearLine(s, shell);
    app.updateSettings({ confirmTypedDeletes: false });
    ctx.steps("typed deletes setting ok");

    // 7. Hindi and the light theme: the drop-down and the dialog fit and carry no English text from the language file.
    const look = { language: app.state.settings.language, theme: app.state.settings.theme, followSystem: app.state.settings.followSystem };
    try {
      await failingSplit(s, shell, n.lang);
      app.updateSettings({ language: "hi", followSystem: false, theme: "forge-day" });
      await sleep(500);
      const problems: string[] = [];
      const m = document.querySelector(`.pane[data-pane="${s.id}"] .ac-fix-menu`) ?? fail("drop-down vanished");
      problems.push(...clippedText(m, "drop-down"), ...languageProblems(m, ["ac.fixHint", "fix.keep", "fix.deleteFolder", "fix.menuKeys"], "drop-down"));
      if (!inside(m.getBoundingClientRect(), paneEl(s.id).getBoundingClientRect())) problems.push("drop-down leaves its pane");
      await pickDeleteRow(s, n.lang);
      await enterAndConfirm(s);
      const d = confirmDialog()!;
      const keys = ["delete.title", "delete.contains", "delete.firstFiles", "delete.folderLabel", ctx.platform === "windows" ? "delete.warningWindows" : "delete.warning", ctx.platform === "windows" ? "delete.recycle" : "delete.trash", "delete.permanent", "common.cancel"];
      problems.push(...clippedText(d, "dialog"), ...languageProblems(d, keys, "dialog"));
      if (!inside(d.getBoundingClientRect(), new DOMRect(0, 0, innerWidth, innerHeight))) problems.push("dialog leaves the window");
      const bg = s.term.options.theme?.background ?? "";
      if (!/^#(f|e)/i.test(bg)) problems.push(`terminal background ${bg} is not a light theme colour`);
      dialogButtons()[0].click();
      await until("Hindi Cancel closes", () => !app.state.deleteConfirm);
      if (problems.length) fail(problems.slice(0, 6).join("; "));
    } finally {
      app.updateSettings(look);
      await sleep(200);
    }
    await clearLine(s, shell);
    ctx.steps("Hindi and light theme ok");
  } finally {
    app.updateSettings({ confirmPaste: settingsBefore.confirmPaste, confirmClose: settingsBefore.confirmClose, confirmTypedDeletes: false });
    await sleep(100);
    if (!full) await app.closeTab(tabId);
  }
  // The narrow-pane checks use their own tab, after the first is left.
  await narrowPane(ctx, profile, shell, n.pop, tabId);
}

/** The autocomplete popup and the drop-down stay inside a narrow pane (FG-015). */
async function narrowPane(ctx: Ctx, profile: string, shell: DeleteShell, name: string, firstTab: string): Promise<void> {
  app.updateSettings({ confirmClose: false });
  const { tabId } = await openTab(profile, `${ctx.root}/${profile}`);
  try {
    for (let i = 0; i < 3; i++) await app.run("splitRight");
    await until("four panes started", () => [...app.sessions.values()].filter((x) => x.ptyId != null && x.cwd).length >= 4, 60000);
    const activeId = app.tab!.active;
    const s = app.sessions.get(activeId)!;
    await until("narrow pane prompt", () => s.atPrompt && s.isPromptReadable(), 30000);
    assertInSandbox(ctx, s, profile);
    const pane = paneEl(activeId).getBoundingClientRect();
    if (pane.width > 330) fail(`the pane is ${Math.round(pane.width)}px wide, not narrow`);
    s.typeText("cd KS");
    const acState = () => {
      const a = app.state.autocomplete;
      return `vis ${document.visibilityState} focus ${document.hasFocus()} tabActive ${app.tab?.active === activeId} ac pane ${a.paneId === activeId ? "this" : a.paneId} line "${a.line}" items ${a.items.length} popup ${a.popupOpen} prompt "${s.getPromptInput()}" enabled ${app.state.settings.autocompleteEnabled}/${app.state.settings.autocompletePopup}`;
    };
    await until("autocomplete popup", () => app.state.autocomplete.paneId === activeId && app.state.autocomplete.popupOpen, 15000).catch((e: Error) => fail(`${e.message}: ${acState()}`));
    await sleep(300);
    const pop = paneEl(activeId).querySelector(".ac-popup:not(.ac-fix-menu)") ?? fail("no popup element");
    if (!inside(pop.getBoundingClientRect(), pane)) fail(`popup ${JSON.stringify(pop.getBoundingClientRect())} leaves the ${Math.round(pane.width)}px pane`);
    await clearLine(s, shell);
    await failingSplit(s, shell, name);
    const menu = paneEl(activeId).querySelector(".ac-fix-menu") ?? fail("no drop-down element");
    if (!inside(menu.getBoundingClientRect(), pane)) fail(`drop-down ${JSON.stringify(menu.getBoundingClientRect())} leaves the pane ${JSON.stringify(pane)}`);
    press(s, "Escape");
    await until("drop-down dismissed", () => !app.state.fixHint);
    ctx.steps(`narrow pane popup ok (${Math.round(pane.width)}px)`);
  } finally {
    await app.closeTab(tabId);
    if (firstTab) await app.closeTab(firstTab).catch(() => {});
  }
}

/** Rust, not this script, refuses a delete or Trash outside the sandbox. */
async function outsideRefused(ctx: Ctx): Promise<void> {
  const tries: [string, string][] = [
    [ctx.root, ".."],
    [ctx.root, ctx.root],
    [ctx.root, "../"],
  ];
  for (const [cwd, target] of tries) {
    let planned = false;
    await api.deletePlan(cwd, target).then(() => (planned = true), () => {});
    if (planned) fail(`delete_plan accepted ${target} (outside the sandbox)`);
    let trashed = false;
    await api.deleteTrash(cwd, target, "dir").then(() => (trashed = true), () => {});
    if (trashed) fail(`delete_trash accepted ${target} (outside the sandbox)`);
  }
  ctx.steps("Rust refuses deletes outside the sandbox ok");
}

function chooseProfiles(platform: string): string[] {
  const ids = app.state.settings.profiles.map((p) => p.id);
  if (platform === "macos") return ["zsh", "bash"].filter((x) => ids.includes(x));
  if (platform === "windows") {
    // Command Prompt has no shell integration (specs/plan-per-platform.md), so none of this is offered there (FG-024).
    return ["pwsh", "powershell"].filter((x) => ids.includes(x));
  }
  return ids.slice(0, 1);
}

export async function runDeleteSteps(steps: (s: string) => void, platform: string): Promise<void> {
  const [root, id] = await api.selftestSandbox();
  const ctx: Ctx = { root, id, platform, steps };
  await outsideRefused(ctx);
  const profiles = chooseProfiles(platform);
  if (profiles.length === 0) fail("no shell profile for the delete steps");
  for (let i = 0; i < profiles.length; i++) await profileFlow(ctx, profiles[i], i === 0);
}
