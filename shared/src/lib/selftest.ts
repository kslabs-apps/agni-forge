// The self-test (KS_FORGE_SELFTEST=1): drives the real app in its real window, the way a
// user would, and reports to Rust, which prints PASS or FAIL and exits. CI runs it on macOS
// and Windows; it never touches the user's settings (Rust gives it a temporary folder).

import { invoke } from "@tauri-apps/api/core";
import { app } from "./app.ts";
import { leaves, paneGeometryProblems, rowsFit, type Rect } from "./layout.ts";
import { api, ipcStats } from "./tauri.ts";
import { getAllWebviewWindows } from "@tauri-apps/api/webviewWindow";
import { clampWindowBounds, parseLayout } from "./layoutStore.ts";
import { extractDiagnosticLinks, resolveDiagnosticPath } from "./diagnostics.ts";
import { failingBlockCommand, shellCheckCommand, sleeperCommand } from "./selftestCommands.ts";
import { webglPool } from "./webglPool.ts";
import { buildCompletions } from "./completer.ts";
import { fixSplitPathCommand, splitPathReadings } from "./spaceFix.ts";
import { runDeleteSteps } from "./selftestDelete.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(what: string, ok: () => boolean | Promise<boolean>, ms = 15000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ok()) return;
    await sleep(100);
  }
  throw new Error(`timed out: ${what}`);
}

function screenText(id: string): string {
  const s = app.sessions.get(id);
  if (!s) return "";
  const b = s.term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? "");
  return lines.join("\n");
}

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

export async function runSelfTest(): Promise<void> {
  if (!(await invoke<boolean>("selftest_enabled"))) return;
  const steps: string[] = [];
  let watched = "";
  const step = (s: string) => {
    steps.push(s);
    void invoke("selftest_progress", { step: s }).catch(() => {});
  };
  void invoke("selftest_progress", { step: "interface started" }).catch(() => {});
  try {
    const info = await api.appInfo();
    step(`platform=${info.platform} profiles=${app.state.settings.profiles.map((p) => p.id).join(",")}`);

    // 1. The first tab's shell starts and runs a command.
    const first = app.tab!;
    const pane = first.active;
    watched = pane;
    await until("shell started", () => app.sessions.get(pane)?.ptyId != null);
    // A first PowerShell start on a fresh Windows machine can take a while.
    await until("first prompt", () => !!app.sessions.get(pane)!.cwd, 60000);
    const firstPromptMs = await invoke<number>("app_uptime_ms");
    const initialRenderer = app.sessions.get(pane)!.renderer;
    step(`renderer=${initialRenderer}`);
    const { line: cmd, want } = shellCheckCommand(info.platform === "windows");
    await sleep(1500);
    await api.write(app.sessions.get(pane)!.ptyId!, `${cmd}\r`);
    await until(`output ${want}`, () => screenText(pane).split("\n").some((l) => l.trim() === want));
    step("shell output ok");
    // Shell integration reports the folder (OSC 7) and marks the prompt (OSC 133).
    await until("folder reported by shell integration", () => !!app.sessions.get(pane)!.cwd);
    step(`folder=${app.sessions.get(pane)!.cwd}`);
    step(`startup-to-prompt=${firstPromptMs}ms`);
    if (info.platform !== "windows") {
      // Output speed: a million lines through the PTY, the parser and the GPU renderer.
      const t0 = performance.now();
      await api.write(app.sessions.get(pane)!.ptyId!, "seq 1 1000000; echo ksforge-done\r");
      await until("a million lines", () => screenText(pane).split("\n").some((l) => l.trim() === "ksforge-done"), 60000);
      step(`million-lines=${Math.round(performance.now() - t0)}ms`);
      app.sessions.get(pane)!.clear();
    }

    // 2. Splits: right, then down, then moving focus and zooming.
    await checkPaneLayout("one pane");
    await app.run("splitRight");
    await until("second pane started", () => leaves(app.tab!.root).every((p) => app.sessions.get(p)?.ptyId != null));
    // FG-010: two panes side by side fill the content area edge to edge, each terminal fitted to its pane.
    await checkPaneLayout("split right");
    step("two panes fill the content area");
    await app.run("splitDown");
    const panes = leaves(app.tab!.root);
    if (panes.length !== 3) throw new Error(`expected 3 panes, got ${panes.length}`);
    await until("all panes started", () => panes.every((p) => app.sessions.get(p)?.ptyId != null));
    await app.run("focusLeft");
    if (app.tab!.active !== pane) throw new Error("focusLeft did not reach the first pane");
    await app.run("zoomPane");
    if (app.tab!.zoomed !== pane) throw new Error("zoom failed");
    await app.run("zoomPane");
    await checkPaneLayout("three panes");
    step("splits, focus and zoom ok");

    // 3. Tabs: a second tab, switch back and forth, close it.
    await app.run("newTab");
    if (app.state.tabs.length !== 2) throw new Error("new tab failed");
    const second = app.state.activeTab;
    await app.run("prevTab");
    if (app.state.activeTab !== first.id) throw new Error("prevTab failed");
    await app.closeTab(second);
    if ((app.state.tabs.length as number) !== 1) throw new Error("close tab failed");
    step("tabs ok");

    // 4. Themes and settings: change the theme and font size; the file follows and the
    //    terminal takes the new colours.
    app.updateSettings({ followSystem: false, theme: "ember", fontSize: 15 });
    await until("settings written", async () => {
      const text = await api.readSettings();
      return !!text && JSON.parse(text).theme === "ember";
    });
    const bg = app.sessions.get(pane)!.term.options.theme?.background;
    if (bg !== "#1a1310") throw new Error(`theme not applied: ${bg}`);
    if (app.sessions.get(pane)!.term.options.fontSize !== 15) throw new Error("font size not applied");
    step("themes and settings ok");

    // 5. Windows: a second window opens with its own tabs, and closes again.
    const before = (await getAllWebviewWindows()).length;
    const label = await api.newWindow();
    await until("second window", async () => (await getAllWebviewWindows()).length === before + 1);
    const second2 = (await getAllWebviewWindows()).find((w) => w.label === label);
    await sleep(1500);
    await second2?.destroy();
    await until("second window closed", async () => (await getAllWebviewWindows()).length === before);
    step("windows ok");

    // 6. The layout saved for session restore reads back with every pane's profile and folder.
    const saved = parseLayout(JSON.parse(JSON.stringify(app.layout())));
    if (!saved || saved.tabs.length !== app.state.tabs.length) throw new Error("layout did not read back");
    if (saved.panes[pane]?.cwd !== app.sessions.get(pane)!.cwd) throw new Error("layout lost a folder");
    step("session layout ok");

    // 7. The running-program check (macOS: foreground process group; Windows: the shell's
    //    child processes), used before closing a pane.
    const sleeper = `${sleeperCommand(info.platform === "windows")}\r`;
    const ptyId = app.sessions.get(pane)!.ptyId!;
    await api.write(ptyId, sleeper);
    await until("running program seen", async () => (await api.busy([ptyId])).includes(ptyId), 10000);
    await until("program ended", async () => !(await api.busy([ptyId])).includes(ptyId), 20000);
    step("running-program check ok");

    // 8. This system's integrations: blur on and off, and the Dock menu (macOS) or the
    //    jump list and process list (Windows).
    await api.setBlur(true);
    await api.setBlur(false);
    const check = await (async () => {
      const end = Date.now() + 15000;
      let last = "";
      while (Date.now() < end) {
        last = await api.platformCheck();
        if (!last.includes("pending")) break;
        await sleep(300);
      }
      return last;
    })();
    if (info.platform === "macos" && !check.includes("dock=true")) throw new Error(`Dock menu missing: ${check}`);
    if (info.platform === "windows" && !(check.includes("jumplist=ok") && check.includes("processList=ok"))) throw new Error(`Windows integration: ${check}`);
    step(`platform ${check}`);

    // 9. Closing a pane gives its space back.
    await app.closePane(panes[2], true);
    if (leaves(app.tab!.root).length !== 2) throw new Error("close pane failed");
    await checkPaneLayout("after closing a pane");
    step("close pane ok");

    // 10. Project Folder Tree, Workflows, Autocomplete & History local IPC round-trip.
    const cwd = app.sessions.get(pane)!.cwd;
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
    step("tree, workflows and autocomplete ok");

    // 11. Command blocks: capture, auto-fold threshold, Copy/Collapse/Expand, error anchor jump,
    //     diagnostic link line jump, session v1->v2 bounds clamp, and 10+ tab WebGL pooling.
    const sess = app.sessions.get(pane)!;
    app.updateSettings({ commandBlockFoldThreshold: 12 });
    const prevBlocks = sess.blocks.length;
    const diagCmd = `${failingBlockCommand(info.platform === "windows", info.settingsPath)}\r`;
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
    step("blocks, diagnostics, v2 bounds and 10+ tab WebGL pooling ok");

    // 12. FG-018: the delete flow in the real app (drop-down, confirmation, Trash, paste gate, settings,
    //     narrow pane, Hindi and light theme), every target inside Rust's sandbox folder.
    app.selectTab(first.id);
    await runDeleteSteps(step, info.platform);

    await invoke("selftest_report", { ok: true, report: steps.join(" | ") });
  } catch (e) {
    // What the first pane showed, to tell a slow shell from a missing prompt report.
    const screen = watched ? JSON.stringify(screenText(watched).replace(/\n+$/, "").slice(-600)) : "";
    const s = watched ? app.sessions.get(watched) : undefined;
    const state = s ? `ipc=${JSON.stringify(ipcStats)} pty=${s.ptyId} exited=${s.exited} cwd=${JSON.stringify(s.cwd)} profile=${s.profile.program} ${s.profile.args.join(" ")}` : "";
    await invoke("selftest_report", { ok: false, report: `${steps.join(" | ")} | ERROR ${e instanceof Error ? e.message : String(e)} | ${state} | screen=${screen}` });
  }
}
