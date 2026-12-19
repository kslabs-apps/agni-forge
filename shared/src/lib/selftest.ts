// The built-in self-test (specs/self-test.md; KS_SELFTEST=1 in a DEV build): drives the real app in its
// real window, the way a user would, step by step, and reports each step to Rust, which writes the one
// KS_SELFTEST line and exits. It never touches the person's own files (src-tauri/src/selftest/mod.rs).
// A production build has none of this: main.tsx loads it only where `__KS_SELFTEST__` is true.

import { getAllWebviewWindows } from "@tauri-apps/api/webviewWindow";
import { openUpdateDialog } from "./updates.ts";
import { app } from "./app.ts";
import { leaves, paneGeometryProblems, rowsFit, type Rect } from "./layout.ts";
import { api } from "./tauri.ts";
import { t } from "./i18n.ts";
import { clampWindowBounds, parseLayout } from "./layoutStore.ts";
import { extractDiagnosticLinks, resolveDiagnosticPath } from "./diagnostics.ts";
import { failingBlockCommand, shellCheckCommand, sleeperCommand } from "./selftestCommands.ts";
import { webglPool } from "./webglPool.ts";
import { buildCompletions } from "./completer.ts";
import { fixSplitPathCommand, splitPathReadings } from "./spaceFix.ts";
import { runDeleteSteps } from "./selftestDelete.ts";
import { languageSwitch, startFresh, themeSwitch, upgradeKept, windowSize } from "./selftestUniversal.ts";
import { rust, screenText, sleep, step, StepError, until, type Begin } from "./selftestKit.ts";

function box(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

/** FG-010: what is wrong with the active tab's panes on screen; empty when they tile the content area and every terminal fits its pane. */
function paneLayoutProblems(): string[] {
  const tab = app.tab;
  if (!tab) return ["no tab"];
  const container = [...document.querySelectorAll(".tab-panes")].find((el) => (el as HTMLElement).style.display !== "none");
  if (!container) return ["no visible .tab-panes"];
  const root = tab.zoomed ? { type: "leaf" as const, id: tab.zoomed } : tab.root;
  const onScreen = new Map<string, Rect>();
  const problems: string[] = [];
  for (const id of leaves(root)) {
    const el = container.querySelector(`.pane[data-pane="${id}"]`);
    if (!el) continue;
    onScreen.set(id, box(el));
    const host = el.querySelector(".pane-host") as HTMLElement | null;
    const scr = el.querySelector(".xterm-screen");
    const term = app.sessions.get(id)?.term;
    if (!host || !scr || !term) {
      problems.push(`${id}: no terminal`);
      continue;
    }
    const cs = getComputedStyle(host);
    const inner = host.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const cell = scr.getBoundingClientRect().height / Math.max(term.rows, 1);
    if (!rowsFit(term.rows, cell, inner)) problems.push(`${id}: ${term.rows} rows of ${cell.toFixed(1)}px in ${inner}px`);
    // The terminal must use its pane: less than two spare rows at the bottom.
    if (cell > 0 && inner - term.rows * cell >= 2 * cell) problems.push(`${id}: ${term.rows} rows leave ${Math.round(inner - term.rows * cell)}px empty`);
  }
  return [...problems, ...paneGeometryProblems(root, box(container), onScreen)];
}

async function checkPaneLayout(what: string): Promise<void> {
  let last: string[] = [];
  try {
    await until(`${what} pane layout`, () => (last = paneLayoutProblems()).length === 0, 5000);
  } catch {
    throw new Error(`${what}: panes do not fill the content area: ${last.join("; ")}`);
  }
}

/** The pane on which a failure reports. */
let watched = "";

/** The start-up itself failed: that is the result. */
export async function startFailed(e: unknown): Promise<void> {
  if (await rust.begin()) await rust.finish(["start", new StepError("start", e).message]);
}

export async function runSelfTest(): Promise<void> {
  // Only the first window tests; the ones it opens are ordinary windows.
  const begin = await rust.begin();
  if (!begin) return;
  let failed: [string, string] | null = null;
  try {
    await steps(begin);
  } catch (e) {
    const s = app.sessions.get(watched);
    // What the pane showed, to tell a slow shell from a missing prompt report.
    const state = s ? ` | pty=${s.ptyId} exited=${s.exited} cwd=${s.cwd} profile=${s.profile.program} ${s.profile.args.join(" ")} | screen: ${screenText(watched).replace(/\n+$/, "").slice(-400)}` : "";
    failed = [e instanceof StepError ? e.step : "start", `${e instanceof Error ? e.message : String(e)}${state}`];
  }
  // The settings and the session are written a moment after they change; after this nothing is.
  await sleep(800);
  await rust.finish(failed);
}

async function steps(begin: Begin): Promise<void> {
  const info = await api.appInfo();
  const windows = info.platform === "windows";

  // U4 comes first: the app was started on what 0.5.0 left behind.
  watched = app.tab!.active;
  await step("upgrade", () => upgradeKept(begin, info.platform));
  await startFresh();

  const first = app.tab!;
  const pane = first.active;
  const session = () => app.sessions.get(pane)!;
  watched = pane;

  // 1. The first tab's shell starts and runs a command.
  const initialRenderer = await step("shell-output", async () => {
    await until("shell started", () => app.sessions.get(pane)?.ptyId != null);
    // A first PowerShell start on a fresh Windows machine can take a while.
    await until("first prompt", () => !!session().cwd, 60000);
    await rust.note(`platform=${info.platform} profiles=${app.state.settings.profiles.map((p) => p.id).join(",")} renderer=${session().renderer}`);
    const { line: cmd, want } = shellCheckCommand(windows);
    await sleep(1500);
    await api.write(session().ptyId!, `${cmd}\r`);
    await until(`output ${want}`, () => screenText(pane).split("\n").some((l) => l.trim() === want));
    return session().renderer;
  });
  // Shell integration reports the folder (OSC 7) and marks the prompt (OSC 133).
  await step("shell-folder", () => until("folder reported by shell integration", () => !!session().cwd && session().atPrompt));
  // The window told Rust that it was drawn: what an update that was just installed waits for (FG-026).
  await step("startup-confirmed", () => until("the start confirmed", rust.startupConfirmed, 5000));
  if (!windows) {
    // Output speed: a million lines through the PTY, the parser and the GPU renderer.
    await step("million-lines", async () => {
      const t0 = performance.now();
      await api.write(session().ptyId!, "seq 1 1000000; echo ksforge-done\r");
      await until("a million lines", () => screenText(pane).split("\n").some((l) => l.trim() === "ksforge-done"), 60000);
      await rust.note(`million-lines=${Math.round(performance.now() - t0)}ms`);
      session().clear();
    });
  }

  // 2. Splits: right, then down, then moving focus and zooming.
  await step("split-panes-fill", async () => {
    await checkPaneLayout("one pane");
    await app.run("splitRight");
    await until("second pane started", () => leaves(app.tab!.root).every((p) => app.sessions.get(p)?.ptyId != null));
    // FG-010: two panes side by side fill the content area edge to edge, each terminal fitted to its pane.
    await checkPaneLayout("split right");
  });
  const panes = await step("splits-focus-zoom", async () => {
    await app.run("splitDown");
    const ids = leaves(app.tab!.root);
    if (ids.length !== 3) throw new Error(`expected 3 panes, got ${ids.length}`);
    await until("all panes started", () => ids.every((p) => app.sessions.get(p)?.ptyId != null));
    await app.run("focusLeft");
    if (app.tab!.active !== pane) throw new Error("focusLeft did not reach the first pane");
    await app.run("zoomPane");
    if (app.tab!.zoomed !== pane) throw new Error("zoom failed");
    await app.run("zoomPane");
    await checkPaneLayout("three panes");
    return ids;
  });

  // 3. Tabs: a second tab, switch back and forth, close it.
  await step("tabs", async () => {
    await app.run("newTab");
    if (app.state.tabs.length !== 2) throw new Error("new tab failed");
    const second = app.state.activeTab;
    await app.run("prevTab");
    if (app.state.activeTab !== first.id) throw new Error("prevTab failed");
    await app.closeTab(second);
    if ((app.state.tabs.length as number) !== 1) throw new Error("close tab failed");
  });

  // 4. Themes and settings: change the theme and font size; the file follows and the
  //    terminal takes the new colours.
  await step("themes-settings", async () => {
    app.updateSettings({ followSystem: false, theme: "ember", fontSize: 15 });
    await until("settings written", async () => {
      const text = await api.readSettings();
      return !!text && JSON.parse(text).theme === "ember";
    });
    const bg = session().term.options.theme?.background;
    if (bg !== "#1a1310") throw new Error(`theme not applied: ${bg}`);
    if (session().term.options.fontSize !== 15) throw new Error("font size not applied");
  });

  // 5. Windows: a second window opens with its own tabs, and closes again.
  await step("second-window", async () => {
    const before = (await getAllWebviewWindows()).length;
    const label = await api.newWindow();
    await until("second window", async () => (await getAllWebviewWindows()).length === before + 1);
    const second2 = (await getAllWebviewWindows()).find((w) => w.label === label);
    await sleep(1500);
    await second2?.destroy();
    await until("second window closed", async () => (await getAllWebviewWindows()).length === before);
  });

  // 6. The layout saved for session restore reads back with every pane's profile and folder.
  await step("session-layout", async () => {
    const saved = parseLayout(JSON.parse(JSON.stringify(app.layout())));
    if (!saved || saved.tabs.length !== app.state.tabs.length) throw new Error("layout did not read back");
    if (saved.panes[pane]?.cwd !== session().cwd) throw new Error("layout lost a folder");
  });

  // 7. The running-program check (macOS: foreground process group; Windows: the shell's
  //    child processes), used before closing a pane.
  await step("running-program", async () => {
    const sleeper = `${sleeperCommand(windows)}\r`;
    const ptyId = session().ptyId!;
    await api.write(ptyId, sleeper);
    await until("running program seen", async () => (await api.busy([ptyId])).includes(ptyId), 10000);
    await until("program ended", async () => !(await api.busy([ptyId])).includes(ptyId), 20000);
  });

  // FG-028: an update asks before it stops a running command. Nothing can be installed here: no update
  // was looked for, so going on ends at "nothing to install". The question is asked over the update
  // pop-up (here with a made-up version), and an Escape there leaves the pop-up open.
  await step("update-question", async () => {
    const dialog = () => document.querySelector<HTMLElement>(".dialog");
    await app.installUpdate();
    if (dialog()) throw new Error("asked although every terminal is idle");
    const ptyId = session().ptyId!;
    await api.write(ptyId, `${sleeperCommand(windows)}\r`);
    await until("running program seen", async () => (await api.busy([ptyId])).includes(ptyId), 10000);
    const made = { ...app.updates.getState(), update: { version: "99.0.0", summary: ["A", "B"] } };
    const popUp = openUpdateDialog({ ...app.updates, getState: () => made });
    if (document.activeElement?.className !== "ks-update-not-now") throw new Error("Not now does not have the focus");
    for (const answer of ["Escape", "cancel", "anyway"] as const) {
      const done = app.installUpdate();
      await until("the question", () => !!dialog());
      const [cancel, anyway] = dialog()!.querySelectorAll<HTMLButtonElement>(".dialog-buttons button");
      if (cancel.textContent !== t("common.cancel") || anyway.textContent !== t("update.busyOk")) throw new Error(`buttons ${cancel.textContent}, ${anyway.textContent}`);
      if (document.activeElement !== cancel) throw new Error("Cancel does not have the focus");
      const at = anyway.getBoundingClientRect();
      if (document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2) !== anyway) throw new Error("the question is behind something");
      if (answer === "Escape") cancel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      else (answer === "cancel" ? cancel : anyway).click();
      await until("the question closes", () => !dialog());
      await done;
      if (session().ptyId !== ptyId || app.updates.getState().progress !== null) throw new Error(`${answer}: something was started or stopped`);
      if (!popUp.isOpen()) throw new Error(`${answer}: the update pop-up closed with the question`);
    }
    popUp.close();
    await until("program ended", async () => !(await api.busy([ptyId])).includes(ptyId), 30000);
  });

  // 8. This system's integrations: blur on and off, and the Dock menu (macOS) or the
  //    jump list and process list (Windows).
  await step("platform-integration", async () => {
    await api.setBlur(true);
    await api.setBlur(false);
    const check = await (async () => {
      const end = Date.now() + 15000;
      let last = "";
      while (Date.now() < end) {
        last = await rust.platform();
        if (!last.includes("pending")) break;
        await sleep(300);
      }
      return last;
    })();
    if (info.platform === "macos" && !check.includes("dock=true")) throw new Error(`Dock menu missing: ${check}`);
    if (windows && !(check.includes("jumplist=ok") && check.includes("processList=ok"))) throw new Error(`Windows integration: ${check}`);
  });

  // 9. Closing a pane gives its space back.
  await step("close-pane", async () => {
    await app.closePane(panes[2], true);
    if (leaves(app.tab!.root).length !== 2) throw new Error("close pane failed");
    await checkPaneLayout("after closing a pane");
  });

  // 10. Project Folder Tree, Workflows, Autocomplete & History local IPC round-trip.
  await step("tree-workflows-autocomplete", async () => {
    const { cwd } = session();
    const page = await api.treeListDir(cwd, false, 0, 50);
    if (!Array.isArray(page.entries)) throw new Error("treeListDir failed");
    app.toggleSidebar(true);
    if (!app.state.sidebarOpen) throw new Error("sidebar did not open");
    app.toggleSidebar(false);
    app.saveWorkflow({
      id: "selftest-wf",
      name: "SelfTest Echo",
      description: "Test workflow",
      category: "custom",
      tags: ["test"],
      command: "echo {{word}}",
      params: [{ name: "word", defaultValue: "ok" }],
      runMode: "insert",
      source: "user",
    });
    await until("workflow saved", async () => {
      const wfText = await api.readWorkflows();
      return !!wfText && wfText.includes("selftest-wf");
    });
    await api.historyRecord("echo ksforge-hist-check", cwd, 0, 12, "zsh", 1000);
    const histHits = await api.historyQuery("echo ksforge-hist", cwd, 5, true);
    if (!histHits.some((h) => h.command === "echo ksforge-hist-check")) throw new Error("history query missed recorded command");
    // FG-009: a folder name with a space completes in both shell forms, and a split `cd` is repaired.
    const spaced = buildCompletions({
      line: "cd KS",
      history: [],
      gitRefs: null,
      recipes: [],
      pathCandidates: [{ label: "KS Project/", insert: "KS Project/", kind: "dir" }],
      pathCommands: [],
      sshHosts: [],
      shell: "posix",
    }).items.map((i) => i.insert);
    if (spaced.join("|") !== 'KS\\ Project/|"KS Project"/') throw new Error(`space completion wrong: ${spaced.join("|")}`);
    if (fixSplitPathCommand("cd KS Project", ["KS Project"], "posix") !== 'cd "KS Project"') throw new Error("split path fix wrong");
    if (splitPathReadings("rm KS Project", ["KS Project"], "posix")[0]?.command !== 'rm "KS Project"') throw new Error("delete readings wrong");
  });

  // 11. Command blocks: capture, auto-fold threshold, Copy/Collapse/Expand, error anchor jump,
  //     diagnostic link line jump, session v1->v2 bounds clamp, and 10+ tab WebGL pooling.
  await step("blocks-diagnostics-webgl", async () => {
    const sess = session();
    const { cwd } = sess;
    app.updateSettings({ commandBlockFoldThreshold: 12 });
    const prevBlocks = sess.blocks.length;
    const diagCmd = `${failingBlockCommand(windows, info.settingsPath)}\r`;
    await api.write(sess.ptyId!, diagCmd);
    await until("failed folded command block", () => sess.blocks.length > prevBlocks);
    const blk = sess.blocks[sess.blocks.length - 1];
    if (blk.exitCode === 0) throw new Error("expected non-zero failed command block");
    if (blk.lineCount < 12) throw new Error(`expected >= 12 block output lines, got ${blk.lineCount}`);
    if (!blk.folded) throw new Error("expected block to auto-fold at threshold 12");
    if (!sess.getBlockOutput(blk.id).includes("error: selftest block failure")) throw new Error("block output missing failure marker");
    if (blk.errorAnchors.length === 0 || blk.errorLine === null) throw new Error("failed block missing diagnostic error anchor");
    if (sess.toggleBlockFold(blk.id) !== false) throw new Error("block unfold failed");
    if (sess.toggleBlockFold(blk.id) !== true) throw new Error("block re-fold failed");
    if (!sess.jumpError(-1)) throw new Error("jumpError failed to scroll to error anchor");

    const diagLinks = extractDiagnosticLinks(`File "${info.settingsPath}", line 2`);
    if (diagLinks.length !== 1 || diagLinks[0].line !== 2) throw new Error("diagnostic link parse failed");
    const diagAbs = resolveDiagnosticPath(cwd, diagLinks[0].path);
    const diagFound = await api.pathsExist(cwd, [diagAbs]);
    if (!diagFound.includes(diagAbs)) throw new Error("pathsExist missed diagnostic file");
    app.openPreview(diagAbs, diagLinks[0].line);
    if (app.state.preview?.path !== diagAbs || app.state.preview?.line !== 2) throw new Error("FilePreview line jump mismatch");
    app.closePreview();

    const v1Parsed = parseLayout({
      version: 1,
      activeTab: 0,
      tabs: [{ root: { type: "leaf", id: "p0" }, active: "p0", title: "", icon: "terminal", color: "" }],
      panes: { p0: { profile: sess.profile.id, cwd } },
    });
    if (!v1Parsed || v1Parsed.version !== 1) throw new Error("v1 layout parse failed");
    const clampedBounds = clampWindowBounds(
      { x: 9500, y: 9500, width: 1000, height: 700, maximized: true, fullscreen: false },
      [{ x: 0, y: 0, width: 1440, height: 900 }],
    );
    if (clampedBounds.x !== 440 || clampedBounds.y !== 200 || !clampedBounds.maximized) throw new Error("bounds clamp failed");
    if (app.layout().version !== 2) throw new Error("app.layout() did not emit version 2");

    // Open 10+ tabs and switch across them to prove WebGL context pooling never blanks terminals.
    app.updateSettings({ confirmClose: false });
    const extraTabs: string[] = [];
    for (let i = 0; i < 10; i++) {
      app.newTab();
      const tid = app.state.activeTab;
      extraTabs.push(tid);
      await until(`tab ${i + 1} mounted`, () => app.session?.renderer === initialRenderer);
    }
    if (app.state.tabs.length < 11) throw new Error(`expected 11+ tabs, got ${app.state.tabs.length}`);
    if (webglPool.size > 6) throw new Error(`webglPool exceeded cap 6: ${webglPool.size}`);
    app.selectTab(extraTabs[0]);
    await until("evicted tab re-acquired WebGL", () => app.session?.renderer === initialRenderer);
    app.selectTab(extraTabs[9]);
    await until("final tab active WebGL", () => app.session?.renderer === initialRenderer);
    if (webglPool.size > 6) throw new Error(`webglPool exceeded cap 6 after switch: ${webglPool.size}`);
    for (const tid of extraTabs) await app.closeTab(tid);
    app.selectTab(first.id);
    await until("first tab active WebGL", () => app.session?.renderer === initialRenderer);
    app.updateSettings({ confirmClose: true, commandBlockFoldThreshold: 80 });
  });

  // 12. The checks every app of the suite has.
  app.selectTab(first.id);
  await step("language", () => languageSwitch());
  await step("theme", () => themeSwitch(pane));
  await step("window-size", () => windowSize(pane, checkPaneLayout, info.platform));

  // 13. FG-018: the delete flow in the real app (drop-down, confirmation, Trash, paste gate, settings,
  //     narrow pane, Hindi and light theme), every target inside Rust's sandbox folder.
  app.selectTab(first.id);
  await runDeleteSteps(begin.files, begin.id, info.platform);
}
