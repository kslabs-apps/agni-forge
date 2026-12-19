// The four checks every app of the suite has (specs/self-test.md): U4 upgrade from the version before,
// U1 English and Hindi, U2 light and dark, U3 small and large window.

import commonEn from "ks-utility/lang/common/en.json";
import commonHi from "ks-utility/lang/common/hi.json";
import appEn from "../locales/en.json";
import appHi from "../locales/hi.json";
import oldMac from "../../src-tauri/src/selftest/v0.5.0/macos/settings.json";
import oldWindows from "../../src-tauri/src/selftest/v0.5.0/windows/settings.json";
import { app } from "./app.ts";
import { api } from "./tauri.ts";
import { t } from "./i18n.ts";
import { leaves } from "./layout.ts";
import { normalize } from "./settings.ts";
import { findTheme } from "./themes.ts";
import { wrongLanguage, type Catalogue } from "./selftestText.ts";
import { clippedHindi, fail, find, inside, none, rust, screenText, shellsReady, shownTexts, sleep, until, windowRect, type Begin } from "./selftestKit.ts";

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").replace(/^\/private\//, "/");
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Settings as they are in the file now. */
const fileSettings = async () => JSON.parse((await api.readSettings()) ?? "{}") as Record<string, unknown>;

/**
 * U4. The app was started on the settings and the session 0.5.0 wrote (src-tauri/src/selftest/v0.5.0, made
 * by 0.5.0's own code): every value is still there, and the window, tabs, panes and folders came back.
 */
export async function upgradeKept(begin: Begin, platform: string): Promise<void> {
  const home = (v: unknown) => JSON.parse(JSON.stringify(v).replaceAll("{home}", JSON.stringify(begin.home).slice(1, -1))) as unknown;
  const old = home(platform === "windows" ? oldWindows : oldMac) as Record<string, unknown>;
  const lost = (now: Record<string, unknown>) =>
    Object.keys(old).filter((k) => {
      // The daily check is gone: the automatic check starts switched off for everybody (D67).
      if (k === "autoUpdate") return app.updates.getState().automatic;
      if (k !== "profiles") return !same(now[k], old[k]);
      // Shells found on this computer may join the list; what was there stays as it was.
      const list = now.profiles as { id: string }[];
      return !(old.profiles as { id: string }[]).every((p) => same(list.find((x) => x.id === p.id), p));
    });
  if (app.state.fileBroken || app.state.problems.length) fail(`0.5.0's settings were not read: ${app.state.problems.join(", ") || "broken file"}`);
  none(lost(app.state.settings as unknown as Record<string, unknown>).map((k) => `setting ${k} of 0.5.0 lost`));
  if (app.theme.id !== "my-ember" || getComputedStyle(document.documentElement).getPropertyValue("--accent") !== "#33aaff") fail("0.5.0's own theme and accent are not in use");

  const tabs = app.state.tabs;
  const shape = tabs.map((x) => `${x.title}|${x.icon}|${x.color}|${leaves(x.root).length}`).join(" ");
  if (shape !== "Build|hammer|#7aa7ff|2 |rocket||1") fail(`0.5.0's tabs came back as ${shape}`);
  if (app.state.activeTab !== tabs[0].id || tabs[0].active !== leaves(tabs[0].root)[1]) fail("another tab or pane is active than in 0.5.0");
  if (tabs[0].root.type !== "split" || Math.abs(tabs[0].root.sizes[0] - 0.6) > 0.001) fail("the split lost its sizes");
  const sep = platform === "windows" ? "\\" : "/";
  const want = [["My Project"], ["My Project", "src"], ["Notes"]].map((p) => norm([begin.home, ...p].join(sep)));
  const panes = tabs.flatMap((x) => leaves(x.root)).map((p) => app.sessions.get(p)!);
  // On Windows the second one is a Command Prompt, which never reports its prompt (FG-024).
  await shellsReady("the shells of 0.5.0's visible panes", panes.slice(0, 2).map((s) => s.id), 60000);
  // Nobody is asked about a shell that only waits: closing, quitting and updating go by this answer (FG-028).
  if (await api.busyAny()) fail("a program counts as running although every restored shell only waits");
  await rust.note(`startup-to-prompt=${await rust.uptime()}ms`);
  for (const [i, s] of panes.entries()) {
    const got = norm(s.cwd);
    if ((platform === "windows" ? got.toLowerCase() : got) !== (platform === "windows" ? want[i].toLowerCase() : want[i])) fail(`pane ${i + 1} is in ${s.cwd}, not ${want[i]}`);
  }
  if (!app.state.sidebarOpen || norm(app.state.sidebarPinnedRoot) !== want[0] || app.state.sidebarWidth !== 300) fail("the folder tree did not come back");
  await until("the folder tree lists the folder", () => (document.querySelector(".sidebar-list")?.textContent ?? "").includes("README.md"));
  // 1100 x 700 in 0.5.0, less on a smaller screen.
  if (innerWidth > 1101 || innerHeight > 701 || innerWidth < 480) fail(`the window is ${innerWidth}x${innerHeight}`);

  // The first change writes the whole file again: nothing of it may go.
  app.updateSettings({ fontSize: 15 });
  await until("settings written", async () => (await fileSettings()).fontSize === 15);
  none(lost({ ...(await fileSettings()), fontSize: old.fontSize }).map((k) => `setting ${k} of 0.5.0 lost when the file was written`));
}

/** Goes on as a new user would start: default settings, one tab. No notification may ask the person for a permission. */
export async function startFresh(): Promise<void> {
  const before = app.state.tabs.map((x) => x.id);
  const { settings } = normalize({}, app.state.found, app.state.platform);
  app.updateSettings({ ...settings, defaultProfile: settings.profiles[0].id, notifyLongCommands: false, confirmClose: false });
  app.pinSidebarRoot("");
  app.toggleSidebar(false);
  app.newTab(undefined, "");
  for (const id of before) await app.closeTab(id);
  app.updateSettings({ confirmClose: true });
}

// ----- U1 -----

const en = { ...commonEn, ...appEn } as Catalogue;
const hi = { ...commonHi, ...appHi } as Catalogue;
const SECTIONS = ["general", "appearance", "productivity", "profiles", "keyboard", "device", "updates", "about"];

/** Chooses `value` in a drop-down list of the page, as a person does. */
function choose(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Opens one settings section and gives its page. */
async function openSection(section: string): Promise<HTMLElement> {
  app.openOverlay("settings", section);
  await until(`settings, ${section}`, () => !!document.querySelector(".settings-body section"));
  await sleep(50);
  return find(".settings");
}

/** The main screens, one after the other; `look` sees each while it is open. */
async function everyScreen(look: (root: Element, what: string) => void): Promise<void> {
  for (const s of SECTIONS) look(await openSection(s), `settings, ${s}`);
  app.openOverlay("palette");
  await until("the command palette", () => !!document.querySelector(".palette-item"));
  look(find(".palette"), "command palette");
  app.closeOverlay();
  app.toggleSidebar(true);
  await until("the folder tree", () => !!document.querySelector(".sidebar"));
  look(find(".sidebar"), "folder tree");
  app.toggleSidebar(false);
  const answer = app.confirm({ title: t("tree.deleteTitle"), body: t("tree.deleteBody", { name: "a.txt" }), ok: t("common.delete"), danger: true });
  await until("a question", () => !!document.querySelector(".dialog"));
  look(find(".dialog"), "question");
  app.state.dialog?.resolve(false);
  await answer;
  look(find(".app"), "window");
}

/** U1. Settings switches the language of every screen at once, both ways. */
export async function languageSwitch(): Promise<void> {
  const before = app.state.settings.language;
  for (const language of ["hi", "en"] as const) {
    await openSection("general");
    choose(find("#language") as HTMLSelectElement, language);
    await until(`language ${language}`, () => document.documentElement.lang === language);
    // The page's language is set before the interface is drawn again: wait for its title, not for a time (FG-037).
    const title = String((language === "hi" ? hi : en)["common.settings"]);
    await until(`the settings drawn in ${language}`, () => shownTexts(find(".settings")).includes(title));
    const problems: string[] = [];
    await everyScreen((root, what) => {
      problems.push(...wrongLanguage(shownTexts(root), language, en, hi).map((p) => `${what}: ${p}`));
      if (language === "hi") problems.push(...clippedHindi(root).map((p) => `${what}: ${p}`));
    });
    none(problems);
    await until("language saved", async () => (await fileSettings()).language === language);
  }
  app.updateSettings({ language: before });
}

// ----- U2 -----

function rgb(css: string): [number, number, number, number] {
  const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  c.fillStyle = css;
  c.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = c.getImageData(0, 0, 1, 1).data;
  return [r, g, b, a];
}

const luminance = ([r, g, b]: readonly number[]) =>
  [0.2126, 0.7152, 0.0722].reduce((sum, w, i) => {
    const x = [r, g, b][i] / 255;
    return sum + w * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  }, 0);

/** The contrast of an element's text with what is behind it (WCAG). */
function contrast(el: Element): number {
  let behind: Element | null = el;
  let back = rgb(getComputedStyle(el).backgroundColor);
  while (back[3] < 250 && (behind = behind.parentElement)) back = rgb(getComputedStyle(behind).backgroundColor);
  const [a, b] = [luminance(rgb(getComputedStyle(el).color)), luminance(back)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

/** U2. A light and a dark scheme, picked in Settings: the window, its text and the terminal follow. */
export async function themeSwitch(pane: string): Promise<void> {
  const { followSystem, theme } = app.state.settings;
  app.updateSettings({ followSystem: false });
  for (const id of ["forge-day", "ember", "forge-day"]) {
    const want = findTheme(id, [])!;
    await openSection("appearance");
    const card = [...document.querySelectorAll<HTMLElement>(".theme-card")].find((c) => c.querySelector(".theme-name")?.textContent === want.name);
    (card ?? fail(`no card for ${id}`)).click();
    await until(`${id} in use`, () => document.documentElement.dataset.dark === String(want.dark) && app.sessions.get(pane)?.term.options.theme?.background === want.background);
    if (getComputedStyle(document.documentElement).colorScheme !== (want.dark ? "dark" : "light")) fail(`${id}: the window keeps the other look`);
    if (luminance(rgb(getComputedStyle(find(".settings")).backgroundColor)) > 0.5 === want.dark) fail(`${id}: Settings keeps the other background`);
    await sleep(250);
    // Colours fade over as fast as frames are drawn, which on a computer without a graphics card can take longer: look at where they end.
    for (const a of document.getAnimations()) if (a instanceof CSSTransition) a.finish();
    const pale = [...document.querySelectorAll(".settings h3, .settings label, .settings .nav-item span, .settings .hint, .tab-title")].filter((el) => contrast(el) < 3);
    none(pale.map((el) => `${id}: "${el.textContent?.slice(0, 40)}" has a contrast of ${contrast(el).toFixed(1)}`));
  }
  app.updateSettings({ followSystem: true });
  if (app.theme.dark !== app.state.systemDark) fail("the theme does not follow the system");
  app.updateSettings({ followSystem, theme });
  app.closeOverlay();
}

// ----- U3 -----

/** Sizes the window and waits until the page has settled in it (a screen may be smaller than asked). */
async function resize(width: number, height: number): Promise<void> {
  const before = `${innerWidth}x${innerHeight}`;
  await rust.resize(width, height);
  // The page hears of it a moment later; only a window that keeps its size after 3 s is taken to have it already.
  const unchanged = Date.now() + 3000;
  let last = "";
  await until("the window has its size", async () => {
    const now = `${innerWidth}x${innerHeight}`;
    const settled = now === last && (now !== before || Date.now() > unchanged);
    last = now;
    await sleep(250);
    return settled;
  });
}

/** U3. The smallest window and a large one: everything stays reachable, and the shell gets the new width. */
export async function windowSize(pane: string, paneLayout: (what: string) => Promise<void>, platform: string): Promise<void> {
  const before = { w: innerWidth, h: innerHeight };
  const cols: number[] = [];
  for (const [w, h] of [[480, 300], [1400, 850], [480, 300]]) {
    await resize(w, h);
    const what = `${innerWidth}x${innerHeight}`;
    const problems: string[] = [];
    const look = (selector: string) => {
      const el = find(selector);
      if (!inside(el.getBoundingClientRect(), windowRect())) problems.push(`${what}: ${selector} leaves the window`);
    };
    if (document.documentElement.scrollWidth > innerWidth) problems.push(`${what}: the page is wider than the window`);
    for (const b of document.querySelectorAll(".tabbar-actions button")) if (b.clientWidth && !inside(b.getBoundingClientRect(), windowRect())) problems.push(`${what}: button "${b.getAttribute("aria-label")}" leaves the window`);
    await paneLayout(what);
    const term = app.sessions.get(pane)!.term;
    cols.push(term.cols);
    if (platform !== "windows") {
      const size = `${term.rows} ${term.cols}`;
      await api.write(app.sessions.get(pane)!.ptyId!, "stty size\r");
      await until(`the shell sees ${size}`, () => screenText(pane).split("\n").some((l) => l.trim() === size));
    }
    await openSection("general");
    look(".settings");
    look(".settings-close");
    app.openOverlay("palette");
    await until("the command palette", () => !!document.querySelector(".palette-item"));
    look(".palette");
    app.closeOverlay();
    none(problems);
  }
  if (!(cols[1] > cols[0] && cols[2] === cols[0])) fail(`columns ${cols.join(", ")} do not follow the window`);
  await resize(before.w, before.h);
}
