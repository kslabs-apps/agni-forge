// The app's state and everything the user can do: tabs, split panes, project folder tree,
// workflows, intelligent autocomplete, command blocks, overlays, dialogs, settings and updates.
// React components read state through `useApp` and call methods; terminal sessions live beside
// the state, keyed by pane id.

import { getCurrentWindow } from "@tauri-apps/api/window";
import { quitAfterUpdate, updateThenQuit, type UpdateSteps } from "./updateQuit.ts";
import { createUpdates, modalOpen, openUpdateDialog } from "./updates.ts";
import {
  api,
  onMenu,
  onOpenRequest,
  onPtyExit,
  onSettingsFile,
  onSettingsSynced,
  onWorkflowsFile,
  onWorkflowsSynced,
  type AppInfo,
  type DeletePlan,
  type GitRefs,
  type ProjectRecipe,
  type RankedHistory,
  type WindowRequest,
} from "./tauri.ts";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { activeThemeId, LIMITS, normalize, parseFile, serialize, type FoundShell, type Profile, type Settings } from "./settings.ts";
import { BUILT_IN_THEMES, DEFAULT_DARK, findTheme, type Theme } from "./themes.ts";
import * as L from "./layout.ts";
import { ACTIONS, bindingTable, effectiveBindings, fromEvent, isAction, normalize as normalizeKey, type ActionId, type Platform } from "./keys.ts";
import { Session } from "./session.ts";
import { parseLayout, renameLeaves, type SavedLayout, type SavedPane } from "./layoutStore.ts";
import { baseName, pasteWarning } from "./text.ts";
import { errorText, isMsg, setLanguage, t, tk, type TextKey } from "./i18n.ts";
import {
  autoParameterizeCommand,
  BUILT_IN_WORKFLOWS,
  isDestructiveCommand,
  parseWorkflowsFile,
  parseWorkspacesFile,
  renderTemplate,
  resolveCommandForPlatform,
  serializeWorkflows,
  type SavedWorkspace,
  type Workflow,
} from "./workflows.ts";
import { shellKindForProfile } from "./shellQuote.ts";
import { PaneGate } from "./deleteGuard.ts";
import { eraseLineBytes, reviewAfterPlan, reviewDeleteLine } from "./deleteReview.ts";
import { nextFixSelection } from "./fixRows.ts";
import { commandClass, fixSplitPathCommand, splitPathLookupWords, splitPathReadings, type CommandClass } from "./spaceFix.ts";
import { buildCompletions, pathHintForContext, ptyDeltaForSuggestion, type Suggestion } from "./completer.ts";
import { parseCommandContext, type CommandContext } from "./cmdLexer.ts";

export interface Tab {
  id: string;
  root: L.Node;
  active: string;
  zoomed: string | null;
  /** Set by the user; empty: the terminal's own title. */
  title: string;
  icon: string;
  color: string;
  /** When true, typing in any pane of this tab broadcasts to all sibling panes. */
  broadcast?: boolean;
}

export interface Dialog {
  title: string;
  body: string;
  /** Text shown in a box, such as the lines about to be pasted. */
  detail?: string;
  ok: string;
  cancel?: string;
  danger?: boolean;
  /** Cancel has the focus, so Enter keeps everything as it is. */
  cancelFirst?: boolean;
  resolve(ok: boolean): void;
}

export interface MenuItem {
  label: string;
  shortcut?: string;
  run(): void;
  danger?: boolean;
}

export interface Menu {
  x: number;
  y: number;
  items: (MenuItem | "separator")[];
}

export type Overlay = "none" | "palette" | "settings" | "workflow-editor" | "cheatsheet";
export type PaletteMode = "all" | "workflows" | "history" | "files";

export interface AutocompleteState {
  paneId: string;
  line: string;
  context: CommandContext | null;
  ghostSuffix: string;
  ghostFull: string;
  items: Suggestion[];
  selectedIndex: number;
  popupOpen: boolean;
}

/** A file or folder a fix-it reading joined out of split words. */
export interface FixTarget {
  name: string;
  kind: "dir" | "file";
  /** `grep` only: the search text or a file to search. */
  role: "pattern" | "path";
}

/** One line of the drop-down: the command as typed, or one reading of it. */
export interface FixRow {
  kind: "keep" | "reading";
  command: string;
  targets: FixTarget[];
}

/**
 * Offered after a command failed because an unquoted path with spaces was split into words.
 * Ordinary commands: one bar with `fixed`. `grep` and delete commands: a drop-down of `rows`
 * ("Keep as typed" first and preselected); choosing a row only types text.
 */
export interface FixHint {
  paneId: string;
  original: string;
  fixed: string;
  cls: CommandClass;
  rows: FixRow[];
  selected: number;
  cwd: string;
}

/**
 * The confirmation before a delete (D51). `resolved`: one known target, with counts; Trash and
 * red button are both offered. `unresolved`: Agni Forge cannot tell what the command deletes
 * (see `reason`, also a folder Agni Forge will not trash); Trash is not offered. In both modes the red
 * button only lets the shell run the confirmed line, exactly as typed.
 */
export interface DeleteConfirm {
  paneId: string;
  line: string;
  /** The command shown: the line, or what Agni Forge typed when the prompt could not be read. */
  shown: string;
  /** What followed the cursor when the confirmation opened. */
  rest: string;
  cwd: string;
  target: string | null;
  mode: "resolved" | "unresolved";
  /** Text key suffix for the reason (`delete.reason.<reason>`). */
  reason: string;
  plan: DeletePlan | null;
  busy: boolean;
}

export interface PreviewTarget {
  path: string;
  line?: number;
}

interface ClosedTabSnapshot {
  tab: Tab;
  panes: Record<string, SavedPane>;
}

export interface State {
  ready: boolean;
  info: AppInfo | null;
  platform: Platform;
  settings: Settings;
  problems: string[];
  fileBroken: boolean;
  found: FoundShell[];
  systemDark: boolean;
  tabs: Tab[];
  activeTab: string;
  overlay: Overlay;
  paletteMode: PaletteMode;
  settingsSection: string;
  searching: boolean;
  searchAllPanes: boolean;
  composerOpen: boolean;
  dialog: Dialog | null;
  menu: Menu | null;
  renaming: string | null;
  toast: string | null;
  fixHint: FixHint | null;
  deleteConfirm: DeleteConfirm | null;
  /** macOS: the last failed command was stopped by privacy protection (D52). */
  privacyHint: { paneId: string } | null;
  fontDelta: number;
  revision: number;
  // Project Folder Tree & Preview
  sidebarOpen: boolean;
  sidebarPinnedRoot: string;
  sidebarWidth: number;
  sidebarFilterFocusRev: number;
  recentProjects: string[];
  preview: PreviewTarget | null;
  // Workflows, Recipes, Workspaces & SSH
  userWorkflows: Workflow[];
  projectWorkflows: Workflow[];
  projectWorkflowsRoot: string;
  projectRecipes: ProjectRecipe[];
  projectRecipesRoot: string;
  workspaces: SavedWorkspace[];
  sshHosts: string[];
  editingWorkflow: Workflow | null;
  // Autocomplete
  autocomplete: AutocompleteState;
}

let counter = 0;
const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${(++counter).toString(36)}`;

function guessPlatform(): Platform {
  return /Mac/.test(navigator.platform) ? "macos" : /Win/.test(navigator.platform) ? "windows" : "linux";
}

const EMPTY_AC: AutocompleteState = {
  paneId: "",
  line: "",
  context: null,
  ghostSuffix: "",
  ghostFull: "",
  items: [],
  selectedIndex: 0,
  popupOpen: false,
};

export class App {
  state: State;
  readonly sessions = new Map<string, Session>();
  readonly updates = createUpdates(() => this.installUpdate());
  private listeners = new Set<() => void>();
  private byPty = new Map<number, Session>();
  private saveTimer = 0;
  private toastTimer = 0;
  private table = new Map<string, ActionId>();
  private closedTabs: ClosedTabSnapshot[] = [];
  private trustedProjectRoots = new Set<string>();
  // Autocomplete caches & async cancellation
  private pathCommandsCache: string[] = [];
  private gitRefsCache = new Map<string, { at: number; refs: GitRefs }>();
  /** The gate in front of each pane's shell input for suggested and typed deletes (D51, `deleteGuard.ts`). */
  private guards = new Map<string, PaneGate>();
  private acGen = 0;
  private acTimer = 0;
  private lastRecipeCwd = "";
  private normalBounds: { x: number; y: number; width: number; height: number } | null = null;
  private windowFlags = { maximized: false, fullscreen: false };
  private boundsTimer = 0;
  private pendingOpenRequests: WindowRequest[] = [];

  constructor() {
    const platform = guessPlatform();
    const initialSettings = normalize({}, [], platform).settings;
    this.state = {
      ready: false,
      info: null,
      platform,
      settings: initialSettings,
      problems: [],
      fileBroken: false,
      found: [],
      systemDark: matchMedia("(prefers-color-scheme: dark)").matches,
      tabs: [],
      activeTab: "",
      overlay: "none",
      paletteMode: "all",
      settingsSection: "general",
      searching: false,
      searchAllPanes: false,
      composerOpen: false,
      dialog: null,
      menu: null,
      renaming: null,
      toast: null,
      fixHint: null,
      deleteConfirm: null,
      privacyHint: null,
      fontDelta: 0,
      revision: 0,
      sidebarOpen: false,
      sidebarPinnedRoot: "",
      sidebarWidth: initialSettings.sidebarWidth,
      sidebarFilterFocusRev: 0,
      recentProjects: [],
      preview: null,
      userWorkflows: [],
      projectWorkflows: [],
      projectWorkflowsRoot: "",
      projectRecipes: [],
      projectRecipesRoot: "",
      workspaces: [],
      sshHosts: [],
      editingWorkflow: null,
      autocomplete: EMPTY_AC,
    };
  }

  // ----- State plumbing -----

  getState = () => this.state;

  subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => {
      this.listeners.delete(f);
    };
  };

  private set(patch: Partial<State>): void {
    this.state = { ...this.state, ...patch };
    for (const f of [...this.listeners]) f();
  }

  private bump(): void {
    this.set({ revision: this.state.revision + 1 });
  }

  // ----- Start-up -----

  async start(): Promise<void> {
    const [info, found, text, wfText, wsText] = await Promise.all([
      api.appInfo(),
      api.shells().catch(() => []),
      api.readSettings().catch(() => null),
      api.readWorkflows().catch(() => null),
      api.readWorkspaces().catch(() => null),
    ]);
    const raw = parseFile(text);
    const { settings, problems } = normalize(raw ?? {}, found, info.platform);
    this.table = bindingTable(settings.keybindings, info.platform);
    setLanguage(settings.language);
    this.set({
      info,
      platform: info.platform,
      found,
      settings,
      sidebarOpen: settings.sidebarVisible,
      sidebarWidth: settings.sidebarWidth,
      problems,
      fileBroken: raw === null,
      userWorkflows: parseWorkflowsFile(wfText, "user"),
      workspaces: parseWorkspacesFile(wsText),
    });
    this.applyChrome();
    if (text === null) this.save();

    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
      this.set({ systemDark: e.matches });
      this.applySettingsToSessions();
    });
    window.addEventListener("keydown", (e) => this.onKey(e), true);
    void onPtyExit(({ id, code }) => this.byPty.get(id)?.handleExit(code));
    void onSettingsFile((t) => this.onSettingsFileChanged(t));
    void onSettingsSynced((t) => this.onSettingsFileChanged(t, false));
    void onWorkflowsFile((t) => this.set({ userWorkflows: parseWorkflowsFile(t, "user") }));
    void onWorkflowsSynced((t) => this.set({ userWorkflows: parseWorkflowsFile(t, "user") }));
    void onMenu((id) => {
      if (id === "secureKeyboardEntry") this.updateSettings({ secureKeyboardEntry: !this.state.settings.secureKeyboardEntry });
      else if (isAction(id)) void this.run(id);
    });
    const openSub = onOpenRequest((r) => {
      if (!this.state.ready) {
        this.pendingOpenRequests.push(r);
        return;
      }
      this.handleOpenRequest(r);
    });
    void getCurrentWebview().onDragDropEvent((e) => {
      if (e.payload.type !== "drop" || e.payload.paths.length === 0) return;
      const ratio = window.devicePixelRatio || 1;
      const at = document.elementFromPoint(e.payload.position.x / ratio, e.payload.position.y / ratio);
      const host = at?.closest("[data-pane]")?.getAttribute("data-pane");
      const session = (host && this.sessions.get(host)) || this.session;
      session?.typeText(e.payload.paths.map((p) => quotePath(p, this.state.platform)).join(" ") + " ");
    });
    window.addEventListener("focus", () => void this.refreshScreenReader());
    void getCurrentWindow().onCloseRequested(async (e) => {
      e.preventDefault();
      await this.closeWindow();
    });

    await openSub.catch(() => {});
    const request = await api.windowRequest().catch(() => null);
    if (!(request?.layout && this.restore(request.layout))) {
      if (request?.cmd?.length) this.openCommandTab(request.cmd, request.cwd ?? undefined);
      else this.newTab(request?.profile ?? undefined, request?.cwd ?? undefined);
      if (request?.cwd) this.rememberProject(request.cwd);
    }
    this.set({ ready: true });
    for (const r of this.pendingOpenRequests.splice(0)) this.handleOpenRequest(r);
    this.subscribe(() => this.scheduleSessionSave());
    const onWindowGeometry = () => {
      clearTimeout(this.boundsTimer);
      this.boundsTimer = window.setTimeout(() => {
        void this.refreshWindowBounds().then((changed) => {
          if (changed && this.state.ready) this.scheduleSessionSave();
        });
      }, 150);
    };
    void getCurrentWindow().onMoved(onWindowGeometry);
    void getCurrentWindow().onResized(onWindowGeometry);
    void this.syncSystem();
    void getCurrentWindow().show().then(() => {
      // Keeps an update that was just installed. The timer is for a window nobody can see (a locked
      // screen): no frame is drawn there, and the new version must not be put back for that.
      const confirm = () => void api.startupConfirmed().catch(() => {});
      requestAnimationFrame(confirm);
      setTimeout(confirm, 3000);
    });
    void this.refreshWindowBounds();
    void this.startUpdates().catch(() => {});

    // Deferred background warmups so startup-to-first-prompt stays fast.
    setTimeout(() => {
      if (this.state.settings.autocompleteImportShellHistory) {
        void api.historyImportShells().catch(() => {});
      }
      void api.completeCommands().then((cmds) => { this.pathCommandsCache = cmds; }).catch(() => {});
      void api.sshHosts().then((hosts) => this.set({ sshHosts: hosts })).catch(() => {});
    }, 600);
  }

  /** The automatic update check, when it is switched on. Its pop-up never comes while the person
   * types or something else is open: then at the next start. */
  private async startUpdates(): Promise<void> {
    let typed = false;
    window.addEventListener("keydown", () => (typed = true), { capture: true, once: true });
    if (!(await this.updates.start())) return;
    const { overlay, deleteConfirm, renaming, menu } = this.state;
    if (typed || overlay !== "none" || deleteConfirm || renaming || menu || modalOpen()) await api.updateLater();
    else openUpdateDialog(this.updates);
  }

  // ----- Settings -----

  get theme(): Theme {
    return this.themeFor("");
  }

  themeFor(override: string): Theme {
    const s = this.state.settings;
    const id = override || activeThemeId(s, this.state.systemDark);
    return findTheme(id, s.customThemes) ?? findTheme(DEFAULT_DARK, [])!;
  }

  allThemes(): Theme[] {
    return [...BUILT_IN_THEMES, ...this.state.settings.customThemes];
  }

  private effective(): Settings {
    const s = this.state.settings;
    const size = Math.min(LIMITS.fontSize[1], Math.max(LIMITS.fontSize[0], s.fontSize + this.state.fontDelta));
    return { ...s, fontSize: size };
  }

  updateSettings(patch: Partial<Settings>): void {
    const settings = { ...this.state.settings, ...patch };
    if (patch.profiles && !settings.profiles.some((p) => p.id === settings.defaultProfile)) {
      settings.defaultProfile = settings.profiles[0]?.id ?? "";
    }
    this.table = bindingTable(settings.keybindings, this.state.platform);
    if (patch.language) setLanguage(patch.language);
    this.set({
      settings,
      sidebarWidth: patch.sidebarWidth ?? this.state.sidebarWidth,
      fileBroken: false,
      problems: [],
    });
    this.applyChrome();
    this.applySettingsToSessions();
    this.save();
    void this.syncSystem();
  }

  private save(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      api.writeSettings(serialize(this.state.settings)).catch((e) => this.showToast(errorText(e)));
    }, 250);
  }

  private onSettingsFileChanged(text: string, toast = true): void {
    const raw = parseFile(text);
    if (raw === null) {
      this.set({ fileBroken: true });
      return;
    }
    const { settings, problems } = normalize(raw, this.state.found, this.state.platform);
    this.table = bindingTable(settings.keybindings, this.state.platform);
    setLanguage(settings.language);
    this.set({ settings, sidebarWidth: settings.sidebarWidth, problems, fileBroken: false });
    this.applyChrome();
    this.applySettingsToSessions();
    void this.syncSystem();
    if (toast) this.showToast(t("toast.settingsReloaded"));
  }

  private applySettingsToSessions(): void {
    const s = this.effective();
    for (const session of this.sessions.values()) {
      const profile = s.profiles.find((p) => p.id === session.profile.id) ?? session.profile;
      session.update(s, this.themeFor(profile.theme), profile);
    }
  }

  private applyChrome(): void {
    const th = this.theme;
    const accent = this.state.settings.accent || th.accent;
    const root = document.documentElement;
    root.style.setProperty("--bg", th.background);
    root.style.setProperty("--fg", th.foreground);
    root.style.setProperty("--accent", accent);
    root.style.setProperty("--danger", th.red);
    root.style.setProperty("--ok", th.green);
    root.style.setProperty("--warn", th.yellow);
    root.style.setProperty("--info", th.blue);
    root.style.setProperty("--cyan", th.cyan);
    root.style.setProperty("--magenta", th.magenta);
    root.style.colorScheme = th.dark ? "dark" : "light";
    root.dataset.dark = String(th.dark);
    root.dataset.platform = this.state.platform;
    root.style.setProperty("--padding", `${this.state.settings.padding}px`);
    const s = this.state.settings;
    root.style.setProperty("--bg-alpha", String(s.backgroundBlur ? s.backgroundOpacity : 1));
    root.dataset.blur = String(s.backgroundBlur);
  }

  // ----- Tabs and panes -----

  get tab(): Tab | undefined {
    return this.state.tabs.find((x) => x.id === this.state.activeTab);
  }

  get session(): Session | undefined {
    const tab = this.tab;
    return tab ? this.sessions.get(tab.active) : undefined;
  }

  profile(id?: string): Profile | undefined {
    const s = this.state.settings;
    return s.profiles.find((p) => p.id === (id || s.defaultProfile)) ?? s.profiles[0];
  }

  private makeSession(profile: Profile, cwd: string): Session {
    const id = newId("p");
    const session = new Session(id, profile, cwd, this.effective(), this.themeFor(profile.theme), this.state.platform, {
      changed: () => {
        if (session.ptyId !== null) this.byPty.set(session.ptyId, session);
        if (session.id === this.session?.id && session.cwd && session.cwd !== this.lastRecipeCwd) {
          this.refreshProjectContext(session.cwd);
        }
        this.bump();
        this.updateWindowTitle();
      },
      exited: (code) => {
        for (const [k, v] of this.byPty) if (v === session) this.byPty.delete(k);
        if (code === 0 && !session.keepOpenOnExit) void this.closePane(id, true);
        else {
          session.writeNote(t("pane.exited", { code }));
          this.bump();
        }
      },
      openLink: (url) => api.openUrl(url).catch((e) => this.showToast(errorText(e))),
      openDiagnostic: (path, line) => this.openPreview(path, line),
      confirmPaste: (text) => this.confirmPaste(text),
      focused: () => this.focusPane(id),
      contextMenu: (x, y) => this.paneMenu(id, x, y),
      error: (e) => this.showToast(errorText(e)),
      commandFinished: ({ command, cwd: cmdCwd, ms, code, shell, privacyBlock }) => {
        if (command && !session.incognito) {
          void api.historyRecord(command, cmdCwd, code, ms, shell, this.state.settings.historyMaxEntries).catch(() => {});
        }
        // Invalidate git refs cache for that repo after a git command finishes.
        if (command.trimStart().startsWith("git ")) {
          this.gitRefsCache.delete(cmdCwd);
        }
        this.guards.get(id)?.guard.disarm();
        void this.commandFinished(session, ms, code);
        if (code !== 0 && command) void this.offerSplitPathFix(id, command, cmdCwd, shell);
        if (privacyBlock && this.state.platform === "macos") this.set({ privacyHint: { paneId: id } });
      },
      userInput: (data) => this.maybeBroadcastInput(id, data),
      guardWrite: (data) => this.guardWrite(id, data),
      commandStarted: () => this.guards.get(id)?.guard.disarm(),
      promptInputChanged: (line) => this.onPromptInputChanged(id, line),
      handlePromptKey: (e) => this.handleAutocompleteKey(id, e),
    });
    this.sessions.set(id, session);
    if (this.screenReader) session.setScreenReaderMode(true);
    return session;
  }

  private maybeBroadcastInput(sourcePaneId: string, data: string): void {
    const tab = this.state.tabs.find((x) => L.contains(x.root, sourcePaneId));
    if (!tab?.broadcast) return;
    for (const pid of L.leaves(tab.root)) {
      if (pid !== sourcePaneId) this.sessions.get(pid)?.sendRaw(data);
    }
  }

  private currentFolder(): string {
    return this.state.settings.newTabsInCurrentFolder ? (this.session?.cwd ?? "") : "";
  }

  newTab(profileId?: string, cwd?: string): void {
    const profile = this.profile(profileId);
    if (!profile) {
      this.showToast(t("error.noProfile"));
      return;
    }
    if (profile.runAsAdmin && this.state.platform === "windows" && !this.state.info?.elevated) {
      void api.runElevated(profile.id).then((ok) => {
        if (!ok) this.showToast(t("error.elevate"));
      });
      return;
    }
    const prevTab = this.tab;
    const session = this.makeSession(profile, cwd ?? this.currentFolder());
    const tab: Tab = { id: newId("t"), root: L.leaf(session.id), active: session.id, zoomed: null, title: "", icon: profile.icon, color: "" };
    this.set({ tabs: [...this.state.tabs, tab], activeTab: tab.id, searching: false, autocomplete: EMPTY_AC });
    if (prevTab) this.syncTabWebgl(prevTab.id, tab.id);
    this.focusSoon();
  }

  private handleOpenRequest(r: WindowRequest): void {
    if (r.cmd?.length) this.openCommandTab(r.cmd, r.cwd ?? undefined);
    else this.newTab(r.profile ?? undefined, r.cwd ?? undefined);
    if (r.cwd) this.rememberProject(r.cwd);
  }

  openCommandTab(cmd: string[], cwd?: string): void {
    const [program, ...args] = cmd;
    if (!program) return;
    const base = this.profile();
    const name = baseName(program);
    const cmdProfile: Profile = {
      id: `cmd-${newId("c")}`,
      name,
      program,
      args,
      cwd: "",
      env: {},
      icon: "terminal",
      theme: base?.theme ?? "",
      shellIntegration: false,
      runAsAdmin: false,
    };
    const prevTab = this.tab;
    const session = this.makeSession(cmdProfile, cwd ?? this.currentFolder());
    session.keepOpenOnExit = true;
    const tab: Tab = { id: newId("t"), root: L.leaf(session.id), active: session.id, zoomed: null, title: name, icon: "terminal", color: "" };
    this.set({ tabs: [...this.state.tabs, tab], activeTab: tab.id, searching: false, autocomplete: EMPTY_AC });
    if (prevTab) this.syncTabWebgl(prevTab.id, tab.id);
    this.focusSoon();
  }

  openSshTab(host: string): void {
    const profile = this.profile();
    if (!profile) return;
    const sshProfile: Profile = { ...profile, id: `ssh-${host}`, name: `SSH: ${host}`, program: "ssh", args: [host], icon: "server", shellIntegration: false };
    const session = this.makeSession(sshProfile, this.currentFolder());
    const tab: Tab = { id: newId("t"), root: L.leaf(session.id), active: session.id, zoomed: null, title: `ssh ${host}`, icon: "server", color: "" };
    const prevTab = this.tab;
    this.set({ tabs: [...this.state.tabs, tab], activeTab: tab.id, searching: false, autocomplete: EMPTY_AC });
    if (prevTab) this.syncTabWebgl(prevTab.id, tab.id);
    this.focusSoon();
  }

  duplicateTab(tabId = this.state.activeTab): void {
    const tab = this.state.tabs.find((x) => x.id === tabId);
    const s = tab && this.sessions.get(tab.active);
    if (!tab || !s) return;
    const prevTab = this.tab;
    const session = this.makeSession(s.profile, s.cwd);
    const copy: Tab = { ...tab, id: newId("t"), root: L.leaf(session.id), active: session.id, zoomed: null, broadcast: false };
    const i = this.state.tabs.indexOf(tab);
    const tabs = [...this.state.tabs];
    tabs.splice(i + 1, 0, copy);
    this.set({ tabs, activeTab: copy.id, autocomplete: EMPTY_AC });
    if (prevTab) this.syncTabWebgl(prevTab.id, copy.id);
    this.focusSoon();
  }

  private patchTab(id: string, patch: Partial<Tab>): void {
    this.set({ tabs: this.state.tabs.map((x) => (x.id === id ? { ...x, ...patch } : x)) });
  }

  private syncTabWebgl(oldTabId: string, newTabId: string): void {
    if (oldTabId === newTabId) return;
    const oldTab = this.state.tabs.find((x) => x.id === oldTabId);
    const newTab = this.state.tabs.find((x) => x.id === newTabId);
    if (oldTab) for (const pid of L.leaves(oldTab.root)) this.sessions.get(pid)?.setVisible(false);
    if (newTab) for (const pid of L.leaves(newTab.root)) this.sessions.get(pid)?.setVisible(true);
  }

  selectTab(id: string): void {
    if (!this.state.tabs.some((x) => x.id === id)) return;
    const prevId = this.state.activeTab;
    this.set({ activeTab: id, searching: false, autocomplete: EMPTY_AC });
    this.syncTabWebgl(prevId, id);
    const cwd = this.session?.cwd;
    if (cwd) this.refreshProjectContext(cwd);
    this.focusSoon();
    this.updateWindowTitle();
  }

  moveTab(from: number, to: number): void {
    const tabs = [...this.state.tabs];
    if (from < 0 || from >= tabs.length || to < 0 || to >= tabs.length || from === to) return;
    const [x] = tabs.splice(from, 1);
    tabs.splice(to, 0, x);
    this.set({ tabs });
  }

  renameTab(id: string, title: string): void {
    this.patchTab(id, { title: title.trim().slice(0, 80) });
    this.set({ renaming: null });
    this.focusSoon();
  }

  setTabLook(id: string, look: { icon?: string; color?: string }): void {
    this.patchTab(id, look);
  }

  split(direction: L.Direction, cwdOverride?: string): Session | undefined {
    const tab = this.tab;
    const current = this.session;
    if (!tab || !current) return undefined;
    const cwd = cwdOverride ?? (this.state.settings.newTabsInCurrentFolder ? current.cwd : "");
    const session = this.makeSession(current.profile, cwd);
    const root = L.split(tab.root, tab.active, direction, session.id, newId("s"));
    this.patchTab(tab.id, { root, active: session.id, zoomed: null });
    this.focusSoon();
    return session;
  }

  focusPane(id: string): void {
    const tab = this.state.tabs.find((x) => L.contains(x.root, id));
    if (!tab) return;
    if (tab.active !== id || this.state.activeTab !== tab.id) {
      const prevId = this.state.activeTab;
      this.set({
        tabs: this.state.tabs.map((x) => (x.id === tab.id ? { ...x, active: id } : x)),
        activeTab: tab.id,
        autocomplete: EMPTY_AC,
      });
      if (prevId !== tab.id) this.syncTabWebgl(prevId, tab.id);
      const cwd = this.sessions.get(id)?.cwd;
      if (cwd) this.refreshProjectContext(cwd);
      this.updateWindowTitle();
    }
  }

  private moveFocus(side: L.Side): void {
    const tab = this.tab;
    if (!tab || tab.zoomed) return;
    const next = L.neighbour(tab.root, tab.active, side);
    if (next) {
      this.patchTab(tab.id, { active: next });
      this.focusSoon();
    }
  }

  private resizePane(side: L.Side): void {
    const tab = this.tab;
    if (!tab || tab.zoomed) return;
    this.patchTab(tab.id, { root: L.resize(tab.root, tab.active, side, 0.05) });
  }

  setSizes(tabId: string, splitId: string, sizes: number[]): void {
    const tab = this.state.tabs.find((x) => x.id === tabId);
    if (tab) this.patchTab(tabId, { root: L.setSizes(tab.root, splitId, sizes) });
  }

  private toggleZoom(): void {
    const tab = this.tab;
    if (!tab) return;
    this.patchTab(tab.id, { zoomed: tab.zoomed ? null : tab.active });
    this.focusSoon();
  }

  toggleBroadcast(): void {
    const tab = this.tab;
    if (!tab) return;
    if (L.leaves(tab.root).length < 2 && !tab.broadcast) {
      this.showToast(t("broadcast.needSplit"));
      return;
    }
    const next = !tab.broadcast;
    this.patchTab(tab.id, { broadcast: next });
    this.showToast(next ? t("broadcast.on") : t("broadcast.off"));
  }

  toggleIncognito(paneId = this.tab?.active): void {
    const s = paneId ? this.sessions.get(paneId) : undefined;
    if (!s) return;
    s.incognito = !s.incognito;
    this.bump();
    this.showToast(s.incognito ? t("toast.incognitoOn") : t("toast.incognitoOff"));
  }

  async closePane(id: string, force = false): Promise<void> {
    const session = this.sessions.get(id);
    if (!force && session && !(await this.confirmClose([session]))) return;
    const tab = this.state.tabs.find((x) => L.contains(x.root, id));
    session?.dispose();
    this.sessions.delete(id);
    this.dropGuard(id);
    if (!tab) return;
    const root = L.remove(tab.root, id);
    if (!root) {
      this.removeTab(tab.id);
      return;
    }
    const active = tab.active === id ? (L.leaves(root)[0] ?? "") : tab.active;
    this.patchTab(tab.id, { root, active, zoomed: null, broadcast: L.leaves(root).length > 1 ? tab.broadcast : false });
    this.focusSoon();
  }

  async closeTab(id = this.state.activeTab): Promise<void> {
    const tab = this.state.tabs.find((x) => x.id === id);
    if (!tab) return;
    const sessions = L.leaves(tab.root).map((p) => this.sessions.get(p)).filter((s): s is Session => !!s);
    if (!(await this.confirmClose(sessions))) return;
    // Save snapshot for Undo Close Tab.
    const panes: Record<string, SavedPane> = {};
    for (const s of sessions) panes[s.id] = { profile: s.profile.id, cwd: s.cwd };
    this.closedTabs.push({ tab: { ...tab, broadcast: false }, panes });
    if (this.closedTabs.length > 20) this.closedTabs.shift();
    for (const s of sessions) {
      s.dispose();
      this.sessions.delete(s.id);
      this.dropGuard(s.id);
    }
    this.removeTab(id);
  }

  reopenClosedTab(): void {
    const snap = this.closedTabs.pop();
    if (!snap) {
      this.showToast(t("toast.noClosedTab"));
      return;
    }
    const ids = new Map<string, string>();
    for (const old of L.leaves(snap.tab.root)) {
      const p = snap.panes[old];
      const profile = this.profile(p?.profile);
      if (!profile) continue;
      ids.set(old, this.makeSession(profile, p?.cwd ?? "").id);
    }
    const root = renameLeaves(snap.tab.root, ids, () => newId("s"));
    if (!root) return;
    const leaves = L.leaves(root);
    const restored: Tab = {
      id: newId("t"),
      root,
      active: ids.get(snap.tab.active) ?? leaves[0],
      zoomed: null,
      title: snap.tab.title,
      icon: snap.tab.icon,
      color: snap.tab.color,
    };
    const prevTab = this.tab;
    this.set({ tabs: [...this.state.tabs, restored], activeTab: restored.id, autocomplete: EMPTY_AC });
    if (prevTab) this.syncTabWebgl(prevTab.id, restored.id);
    this.focusSoon();
  }

  private removeTab(id: string): void {
    const i = this.state.tabs.findIndex((x) => x.id === id);
    const tabs = this.state.tabs.filter((x) => x.id !== id);
    if (tabs.length === 0) {
      this.set({ tabs });
      void getCurrentWindow().destroy();
      return;
    }
    const activeTab = this.state.activeTab === id ? tabs[Math.min(i, tabs.length - 1)].id : this.state.activeTab;
    this.set({ tabs, activeTab, searching: false, autocomplete: EMPTY_AC });
    const nowActive = tabs.find((x) => x.id === activeTab);
    if (nowActive) for (const pid of L.leaves(nowActive.root)) this.sessions.get(pid)?.setVisible(true);
    this.focusSoon();
    this.updateWindowTitle();
  }

  private async confirmClose(sessions: Session[]): Promise<boolean> {
    if (!this.state.settings.confirmClose) return true;
    const ids = sessions.map((s) => s.ptyId).filter((x): x is number => x !== null);
    const busy = ids.length ? await api.busy(ids).catch(() => []) : [];
    if (busy.length === 0) return true;
    return this.confirm({ title: t("confirm.closeTitle"), body: t("confirm.closeBody"), ok: t("confirm.closeOk"), danger: true });
  }

  async closeWindow(): Promise<void> {
    const all = [...this.sessions.values()];
    if (!(await this.confirmClose(all))) return;
    await this.saveSessionNow();
    for (const s of all) s.kill();
    await getCurrentWindow().destroy();
  }

  private updateSteps: UpdateSteps = {
    busy: () => api.busyAny(),
    ask: () => this.confirm({ title: t("update.busyTitle"), body: t("update.busyBody"), ok: t("update.busyOk"), danger: true, cancelFirst: true }),
    download: () => api.updateDownload(),
    keepOpen: async () => void (await api.updateKeepOpen()),
    install: () => api.updateInstall(),
  };

  /** "Install" in the update pop-up. Asks first when a command runs (FG-028). Saves the session and
   * quits once the update can replace the app; a refused or cancelled update leaves the app open. */
  async installUpdate(): Promise<void> {
    const delay = await updateThenQuit(this.updateSteps);
    // First the quit is planned: nothing below may keep the app from ending (FG-039).
    if (delay !== null) quitAfterUpdate(delay, { save: () => this.saveSessionNow(), quit: () => api.quitApp() });
    await this.updates.refresh().catch(() => {});
    if (delay === null) return;
    const { message } = this.updates.getState();
    if (message) this.showToast(tk(message.key, message.params));
  }

  async quit(): Promise<void> {
    if (this.state.settings.confirmClose && (await api.busyAny().catch(() => false))) {
      const ok = await this.confirm({ title: t("confirm.closeTitle"), body: t("confirm.quitBody"), ok: t("confirm.quitOk"), danger: true });
      if (!ok) return;
    }
    await this.saveSessionNow();
    await api.quitApp();
  }

  // ----- Project Folder Tree & File Preview -----

  toggleSidebar(force?: boolean): void {
    const next = force ?? !this.state.sidebarOpen;
    this.set({ sidebarOpen: next });
    if (this.state.settings.sidebarVisible !== next) {
      this.updateSettings({ sidebarVisible: next });
    }
    if (!next) this.focusSoon();
  }

  setSidebarWidth(width: number): void {
    const clamped = Math.max(LIMITS.sidebarWidth[0], Math.min(LIMITS.sidebarWidth[1], Math.round(width)));
    this.set({ sidebarWidth: clamped });
  }

  pinSidebarRoot(path: string): void {
    this.set({ sidebarPinnedRoot: path });
    if (path) this.rememberProject(path);
  }

  openFolderInSidebar(path: string): void {
    this.rememberProject(path);
    this.set({ sidebarOpen: true, sidebarPinnedRoot: path });
  }

  rememberProject(path: string): void {
    if (!path) return;
    const next = [path, ...this.state.recentProjects.filter((p) => p !== path)].slice(0, 12);
    this.set({ recentProjects: next });
  }

  focusFileFilter(): void {
    this.set({ sidebarOpen: true, sidebarFilterFocusRev: this.state.sidebarFilterFocusRev + 1 });
  }

  openPreview(path: string, line?: number): void {
    this.set({ preview: { path, line } });
  }

  closePreview(): void {
    this.set({ preview: null });
    this.focusSoon();
  }

  /** Sends a safe shell-appropriate `cd` command into the active terminal pane. */
  cdInActiveTerminal(dirPath: string): void {
    const s = this.session;
    if (!s) return;
    const isCmd = this.state.platform === "windows" && s.profile.id === "cmd";
    const quoted = quotePath(dirPath, this.state.platform);
    const cmd = isCmd ? `cd /d ${quoted}\r` : `cd ${quoted}\r`;
    s.typeText(cmd);
  }

  /** Inserts a quoted file/folder path into the active pane (e.g. drag from Folder Tree). */
  insertPathInActiveTerminal(filePath: string): void {
    this.session?.typeText(quotePath(filePath, this.state.platform) + " ");
  }

  // ----- Workflows, Project Recipes & Workspaces -----

  private refreshProjectContext(cwd: string): void {
    this.lastRecipeCwd = cwd;
    if (!this.state.settings.workflowsIncludeProjectRecipes) return;
    void api
      .discoverRecipes(cwd)
      .then((res) => {
        const projWfs = res.projectWorkflowsJson ? parseWorkflowsFile(res.projectWorkflowsJson, "project") : [];
        this.set({
          projectRecipes: res.recipes,
          projectRecipesRoot: res.root,
          projectWorkflows: projWfs,
          projectWorkflowsRoot: res.root,
        });
      })
      .catch(() => {});
  }

  allWorkflows(): Workflow[] {
    const out: Workflow[] = [...this.state.userWorkflows];
    if (this.state.settings.workflowsIncludeProjectRecipes) {
      out.push(...this.state.projectWorkflows);
    }
    if (this.state.settings.workflowsIncludeBuiltins) {
      const userIds = new Set(out.map((w) => w.id));
      for (const b of BUILT_IN_WORKFLOWS) {
        if (!userIds.has(b.id)) out.push(b);
      }
    }
    return out;
  }

  async runWorkflow(wf: Workflow, values: Record<string, string>, immediateOverride?: boolean): Promise<void> {
    const s = this.session;
    if (!s) return;
    const rawCmd = resolveCommandForPlatform(wf, this.state.platform, s.profile.id);
    const rendered = renderTemplate(rawCmd, values, wf.params).trim();
    const shouldRun = immediateOverride ?? wf.runMode === "run";

    // Project workflows require explicit per-repo trust before immediate execution.
    if (wf.source === "project" && shouldRun && !this.trustedProjectRoots.has(this.state.projectWorkflowsRoot)) {
      const ok = await this.confirm({
        title: t("workflow.trustTitle"),
        body: t("workflow.trustBody", { folder: this.state.projectWorkflowsRoot }),
        detail: rendered,
        ok: t("workflow.trustOk"),
      });
      if (!ok) return;
      this.trustedProjectRoots.add(this.state.projectWorkflowsRoot);
    }

    if (shouldRun && (wf.confirmBeforeRun || isDestructiveCommand(rendered))) {
      const ok = await this.confirm({
        title: t("workflow.confirmTitle"),
        body: t("workflow.confirmBody"),
        detail: rendered,
        ok: t("workflow.runNow"),
        danger: true,
      });
      if (!ok) return;
    }

    if (wf.steps && wf.steps.length > 0 && shouldRun) {
      for (const step of wf.steps) {
        const cmd = renderTemplate(step.command, values, wf.params).trim();
        let target: Session | undefined = this.session;
        if (step.split === "row") target = this.split("row", step.cwd);
        else if (step.split === "column") target = this.split("column", step.cwd);
        else if (step.split === "newTab") {
          this.newTab(undefined, step.cwd);
          target = this.session;
        }
        if (cmd && target) {
          setTimeout(() => target?.typeText(cmd + "\r"), step.split && step.split !== "none" ? 350 : 0);
        }
      }
      return;
    }

    s.typeText(shouldRun ? rendered + "\r" : rendered);
  }

  saveWorkflow(wf: Workflow): void {
    const clean: Workflow = { ...wf, source: "user" };
    const rest = this.state.userWorkflows.filter((x) => x.id !== clean.id);
    const next = [clean, ...rest];
    this.set({ userWorkflows: next, editingWorkflow: null, overlay: "none" });
    void api.writeWorkflows(serializeWorkflows(next)).catch((e) => this.showToast(errorText(e)));
    this.showToast(t("toast.workflowSaved", { name: clean.name }));
    this.focusSoon();
  }

  deleteWorkflow(id: string): void {
    const next = this.state.userWorkflows.filter((x) => x.id !== id);
    this.set({ userWorkflows: next });
    void api.writeWorkflows(serializeWorkflows(next)).catch((e) => this.showToast(errorText(e)));
  }

  openWorkflowEditor(draft?: Workflow): void {
    this.set({
      editingWorkflow: draft ?? {
        id: newId("wf-"),
        name: "",
        description: "",
        category: "custom",
        tags: [],
        command: "",
        params: [],
        runMode: "insert",
        source: "user",
      },
      overlay: "workflow-editor",
    });
  }

  /** History-to-Workflow: auto-parameterizes a shell command and opens the editor. */
  saveCommandAsWorkflow(command: string): void {
    const { template, params } = autoParameterizeCommand(command);
    const firstWord = command.trim().split(/\s+/)[0] || "Command";
    this.openWorkflowEditor({
      id: newId("wf-"),
      name: `${firstWord}: ${command.trim().slice(0, 32)}`,
      description: "",
      category: firstWord === "git" ? "git" : firstWord === "docker" ? "containers" : "custom",
      tags: [firstWord],
      command: template,
      params,
      runMode: "insert",
      source: "user",
    });
  }

  saveNamedWorkspace(name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    const ws: SavedWorkspace = {
      id: newId("ws-"),
      name: trimmed.slice(0, 60),
      rootDir: this.state.sidebarPinnedRoot || this.session?.cwd || "",
      layout: this.layout(),
      savedAt: Date.now(),
    };
    const next = [ws, ...this.state.workspaces.filter((w) => w.name.toLowerCase() !== trimmed.toLowerCase())].slice(0, 30);
    this.set({ workspaces: next });
    void api.writeWorkspaces(JSON.stringify(next, null, 2) + "\n").catch((e) => this.showToast(errorText(e)));
    this.showToast(t("toast.workspaceSaved", { name: ws.name }));
  }

  loadNamedWorkspace(ws: SavedWorkspace): void {
    // Cleanly dispose existing tabs & rebuild from the saved workspace snapshot.
    for (const s of this.sessions.values()) s.dispose();
    this.sessions.clear();
    this.byPty.clear();
    if (!this.restore(ws.layout)) {
      this.newTab(undefined, ws.rootDir || undefined);
    }
    if (ws.rootDir) this.openFolderInSidebar(ws.rootDir);
    this.showToast(t("toast.workspaceLoaded", { name: ws.name }));
  }

  deleteNamedWorkspace(id: string): void {
    const next = this.state.workspaces.filter((w) => w.id !== id);
    this.set({ workspaces: next });
    void api.writeWorkspaces(JSON.stringify(next, null, 2) + "\n").catch(() => {});
  }

  // ----- Intelligent Autocomplete -----

  private onPromptInputChanged(paneId: string, line: string): void {
    this.guards.get(paneId)?.reading(line);
    if (paneId !== this.tab?.active) return;
    if (line && this.state.fixHint) this.set({ fixHint: null });
    if (line && this.state.privacyHint) this.set({ privacyHint: null });
    const s = this.state.settings;
    if (!s.autocompleteEnabled || (!s.autocompleteGhost && !s.autocompletePopup)) {
      if (this.state.autocomplete.line) this.set({ autocomplete: EMPTY_AC });
      return;
    }
    if (!line || line.length > 512) {
      // An empty prompt (a command started or ended): a suggestion still being worked out for the line
      // that was there is dropped, or it would appear later over the fix-it drop-down (FG-020).
      this.acGen++;
      clearTimeout(this.acTimer);
      if (this.state.autocomplete.line || this.state.autocomplete.popupOpen) this.set({ autocomplete: EMPTY_AC });
      return;
    }
    clearTimeout(this.acTimer);
    const gen = ++this.acGen;
    this.acTimer = window.setTimeout(() => void this.computeAutocomplete(paneId, line, gen), 18);
  }

  private async computeAutocomplete(paneId: string, line: string, gen: number): Promise<void> {
    const session = this.sessions.get(paneId);
    if (!session || !session.atPrompt || !session.isNormalBuffer() || session.ptyId === null) {
      this.set({ autocomplete: EMPTY_AC });
      return;
    }
    // Password-prompt safety guard on Unix: skip autocomplete when terminal ECHO is off.
    if (this.state.platform !== "windows") {
      const echo = await api.echoEnabled(session.ptyId).catch(() => true);
      if (gen !== this.acGen) return;
      if (!echo) {
        this.set({ autocomplete: EMPTY_AC });
        return;
      }
    }
    const cwd = session.cwd || this.state.info?.home || "";
    const shellKind = shellKindForProfile(session.profile.id);
    const ctx = parseCommandContext(line, shellKind);
    const { needsPaths, dirsOnly } = pathHintForContext(ctx);

    const [hist, paths, gitRefs] = await Promise.all([
      api.historyQuery(line, cwd, 12, false).catch((): RankedHistory[] => []),
      needsPaths && cwd ? api.completePaths(cwd, ctx.currentToken, dirsOnly, 40).catch(() => []) : Promise.resolve([]),
      ctx.command === "git" && cwd ? this.cachedGitRefs(cwd) : Promise.resolve(null),
    ]);
    if (gen !== this.acGen) return;

    const result = buildCompletions({
      line,
      history: hist,
      gitRefs,
      recipes: this.state.projectRecipes,
      pathCandidates: paths,
      pathCommands: this.pathCommandsCache,
      sshHosts: this.state.sshHosts,
      shell: shellKind,
      windows: this.state.platform === "windows",
    });
    const st = this.state.settings;
    const atEnd = session.isCursorAtEndOfInput();
    const showPopup = st.autocompletePopup && result.items.length > 0 && (line.trim().length >= 2 || ctx.afterSpace);
    this.set({
      autocomplete: {
        paneId,
        line,
        context: result.context,
        ghostSuffix: st.autocompleteGhost && atEnd ? result.ghostSuffix : "",
        ghostFull: st.autocompleteGhost && atEnd ? result.ghostFull : "",
        items: result.items,
        selectedIndex: 0,
        popupOpen: showPopup,
      },
    });
  }

  /** After a failed command: if joining its words names an existing file or folder, offer the quoted command. */
  private async offerSplitPathFix(paneId: string, command: string, cwd: string, profileId: string): Promise<void> {
    const lookups = splitPathLookupWords(command);
    if (lookups.length === 0 || !cwd) return;
    const found = await Promise.all(lookups.map((w) => api.completePaths(cwd, w, false, 200).catch(() => [])));
    const candidates = found.flat();
    const entries = candidates.map((c) => c.label.replace(/[\\/]$/, ""));
    const shell = shellKindForProfile(profileId);
    const cls = commandClass(command, shell);
    if (cls === "ordinary") {
      const fixed = fixSplitPathCommand(command, entries, shell);
      if (fixed && fixed !== command) this.set({ fixHint: { paneId, original: command, fixed, cls, rows: [], selected: 0, cwd } });
      return;
    }
    const kinds = new Map(candidates.map((c) => [c.label.replace(/[\\/]$/, ""), c.kind === "dir" ? "dir" : "file"] as const));
    const readings = splitPathReadings(command, entries, shell).filter((r) => r.command !== command);
    if (readings.length === 0) return;
    const rows: FixRow[] = [
      { kind: "keep", command, targets: [] },
      ...readings.map((r): FixRow => ({
        kind: "reading",
        command: r.command,
        targets: r.names.map((name, i) => ({ name, kind: kinds.get(name) ?? "file", role: r.roles[i] })),
      })),
    ];
    this.set({ fixHint: { paneId, original: command, fixed: rows[1].command, cls, rows, selected: 0, cwd } });
  }

  dismissPrivacyHint(): void {
    if (this.state.privacyHint) this.set({ privacyHint: null });
  }

  openPrivacySettings(): void {
    this.set({ privacyHint: null });
    void api.openPrivacySettings().catch((e) => this.showToast(errorText(e)));
  }

  dismissFixHint(): void {
    if (this.state.fixHint) this.set({ fixHint: null });
  }

  moveFixSelection(delta: number): void {
    const hint = this.state.fixHint;
    if (!hint || hint.rows.length === 0) return;
    this.set({ fixHint: { ...hint, selected: nextFixSelection(hint.selected, hint.rows.length, delta) } });
  }

  /** Types the corrected command into the prompt (never runs it); the user presses Enter. */
  acceptFixHint(row = this.state.fixHint?.selected ?? 0): boolean {
    const hint = this.state.fixHint;
    const session = hint ? this.sessions.get(hint.paneId) : undefined;
    if (!hint || !session) return false;
    const text = hint.rows.length > 0 ? (hint.rows[row]?.command ?? hint.original) : hint.fixed;
    this.set({ fixHint: null });
    if (hint.cls === "delete" && hint.rows[row]?.kind === "reading") {
      this.gateFor(hint.paneId).guard.arm(text, hint.cwd);
    }
    session.typeText(text);
    return true;
  }

  private async cachedGitRefs(cwd: string): Promise<GitRefs | null> {
    const cached = this.gitRefsCache.get(cwd);
    if (cached && Date.now() - cached.at < 8000) return cached.refs;
    const refs = await api.gitRefs(cwd).catch(() => null);
    if (refs) this.gitRefsCache.set(cwd, { at: Date.now(), refs });
    return refs;
  }

  dismissAutocomplete(): void {
    this.acGen++;
    if (this.state.autocomplete.popupOpen || this.state.autocomplete.ghostSuffix) {
      this.set({ autocomplete: EMPTY_AC });
    }
  }

  acceptGhost(nextWordOnly = false): boolean {
    const ac = this.state.autocomplete;
    const s = this.sessions.get(ac.paneId);
    if (!s || !ac.ghostSuffix) return false;
    let chunk = ac.ghostSuffix;
    if (nextWordOnly) {
      const m = /^\s*\S+/.exec(chunk);
      chunk = m ? m[0] : chunk;
    }
    s.typeText(chunk);
    this.dismissAutocomplete();
    return true;
  }

  acceptCompletion(index = this.state.autocomplete.selectedIndex): boolean {
    const ac = this.state.autocomplete;
    const s = this.sessions.get(ac.paneId);
    const item = ac.items[index];
    if (!s || !item || !ac.context) return false;
    const delta = ptyDeltaForSuggestion(ac.context, item);
    if (delta) s.typeText(delta);
    this.dismissAutocomplete();
    return true;
  }

  private handleAutocompleteKey(paneId: string, e: KeyboardEvent): boolean {
    if (this.state.privacyHint?.paneId === paneId && e.key === "Escape") {
      e.preventDefault();
      this.dismissPrivacyHint();
      return true;
    }
    const hint = this.state.fixHint;
    if (hint && hint.paneId === paneId && this.state.overlay === "none") {
      const plain = !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
      if (hint.rows.length > 0 && plain && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        this.moveFixSelection(e.key === "ArrowDown" ? 1 : -1);
        return true;
      }
      if (plain && (e.key === "Tab" || (hint.rows.length > 0 && e.key === "Enter"))) {
        e.preventDefault();
        return this.acceptFixHint();
      }
      if (e.key === "Escape") {
        e.preventDefault();
        this.dismissFixHint();
        return true;
      }
    }
    const ac = this.state.autocomplete;
    if (ac.paneId !== paneId || this.state.overlay !== "none") return false;
    const session = this.sessions.get(paneId);
    if (!session) return false;

    // Right Arrow at end-of-input accepts inline ghost suggestion.
    if (e.key === "ArrowRight" && !e.metaKey && !e.ctrlKey && !e.shiftKey && ac.ghostSuffix && session.isCursorAtEndOfInput()) {
      e.preventDefault();
      return this.acceptGhost(e.altKey);
    }
    if (e.key === "Escape" && (ac.popupOpen || ac.ghostSuffix)) {
      e.preventDefault();
      this.dismissAutocomplete();
      return true;
    }
    if (ac.popupOpen && ac.items.length > 0) {
      if (e.key === "ArrowDown" && (e.ctrlKey || e.altKey)) {
        e.preventDefault();
        this.set({ autocomplete: { ...ac, selectedIndex: (ac.selectedIndex + 1) % ac.items.length } });
        return true;
      }
      if (e.key === "ArrowUp" && (e.ctrlKey || e.altKey)) {
        e.preventDefault();
        this.set({ autocomplete: { ...ac, selectedIndex: (ac.selectedIndex - 1 + ac.items.length) % ac.items.length } });
        return true;
      }
      if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && this.state.settings.autocompleteTabAccepts) {
        e.preventDefault();
        return this.acceptCompletion(ac.selectedIndex);
      }
    }
    // Explicit Ctrl+Space triggers/accepts top completion without fighting native Tab.
    if (e.key === " " && e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      if (ac.popupOpen && ac.items.length > 0) return this.acceptCompletion(ac.selectedIndex);
      const line = session.getPromptInput();
      if (line) void this.computeAutocomplete(paneId, line, ++this.acGen);
      return true;
    }
    return false;
  }

  // ----- Delete confirmation (D51) -----

  private gateFor(paneId: string): PaneGate {
    let g = this.guards.get(paneId);
    if (!g) {
      g = new PaneGate({
        context: () => {
          const session = this.sessions.get(paneId);
          return {
            reading: session?.getPromptInput() ?? "",
            atEnd: session?.isCursorAtEndOfInput() ?? false,
            rest: session?.getPromptRest() ?? "",
            readable: session?.isPromptReadable() ?? false,
            atPrompt: !!session && session.atPrompt && session.isNormalBuffer(),
            cwd: session?.cwd ?? "",
            shell: shellKindForProfile(session?.profile.id ?? ""),
            typedOn: this.state.settings.confirmTypedDeletes,
          };
        },
        now: () => Date.now(),
        schedule: (ms, fn) => void window.setTimeout(fn, ms),
        refused: () => this.showToast(t("delete.pasteHeld")),
        startReview: (line, forced) => {
          const session = this.sessions.get(paneId);
          if (session) void this.reviewDelete(paneId, session, line, forced);
          else this.guards.get(paneId)?.finishReview();
        },
      });
      this.guards.set(paneId, g);
    }
    return g;
  }

  /**
   * The one gate in front of every write of input to a pane's shell (keys, paste, typed text, broadcast).
   * Returns false to hold the data back; a line break held for a suggested (or, with the Settings switch,
   * a typed) delete starts the review instead.
   */
  private guardWrite(paneId: string, data: string): boolean {
    const g = this.guards.get(paneId);
    if (!g?.guard.armed && !g?.guard.busy && !this.state.settings.confirmTypedDeletes) return true;
    return this.gateFor(paneId).input(data);
  }

  private async reviewDelete(paneId: string, session: Session, lineAtHold: string, forced: string | null): Promise<void> {
    const gate = this.gateFor(paneId);
    const guard = gate.guard;
    let opened = false;
    try {
      const shell = shellKindForProfile(session.profile.id);
      const cwd = session.cwd;
      const line = forced ? session.getPromptInput() : lineAtHold;
      const armed = guard.armed ? { inserted: guard.armed.inserted, cwd: guard.armed.cwd } : null;
      // A program in front of the shell means a nested or remote shell: its folder is not known here.
      const nested = session.ptyId === null ? true : await api.busy([session.ptyId]).then((b) => b.length > 0, () => true);
      const review = forced
        ? ({ kind: "unresolved", reason: forced } as const)
        : reviewDeleteLine({ line, shell, armed, typedOn: this.state.settings.confirmTypedDeletes, cwd, nested, atEnd: session.isCursorAtEndOfInput() });
      const base = { paneId, line, shown: (line + session.getPromptRest()).trim() || (armed?.inserted ?? ""), rest: session.getPromptRest(), cwd, busy: false };
      let confirm: DeleteConfirm | null = null;
      if (review.kind === "pass") {
        this.releaseLine(session, line);
      } else if (review.kind === "unresolved") {
        confirm = { ...base, target: null, mode: "unresolved", reason: review.reason, plan: null };
      } else {
        let plan: DeletePlan | null = null;
        let outcome: Parameters<typeof reviewAfterPlan>[0];
        try {
          plan = await api.deletePlan(cwd, review.target);
          outcome = { ok: true, kind: plan.kind };
        } catch (err) {
          outcome = { ok: false, code: isMsg(err) ? err.code : "error.deleteUnsafe" };
        }
        const after = reviewAfterPlan(outcome, review.suggested, review.recursive);
        if (after.kind === "pass") this.releaseLine(session, line);
        else if (after.kind === "unresolved") confirm = { ...base, target: null, mode: "unresolved", reason: after.reason, plan: null };
        else confirm = { ...base, target: review.target, mode: "resolved", reason: "", plan };
      }
      // One confirmation at a time: another pane's stays, and Enter here asks again later.
      if (confirm && !this.state.deleteConfirm && this.sessions.has(paneId)) {
        opened = true;
        this.set({ deleteConfirm: confirm, autocomplete: EMPTY_AC });
      }
    } finally {
      if (!opened) gate.finishReview();
    }
  }

  /** The review found nothing to ask: lets the shell run the line, if it is still exactly what was reviewed. */
  private releaseLine(session: Session, line: string): void {
    if (session.getPromptInput() === line) session.sendUnguarded("\r");
  }

  /** The pane is gone, and with it its gate and an open confirmation. */
  private dropGuard(paneId: string): void {
    this.guards.delete(paneId);
    if (this.state.deleteConfirm?.paneId === paneId) this.set({ deleteConfirm: null });
  }

  private closeDelete(paneId: string): void {
    this.guards.get(paneId)?.finishReview();
    this.set({ deleteConfirm: null });
    this.focusSoon();
  }

  cancelDelete(): void {
    const c = this.state.deleteConfirm;
    if (c && !c.busy) this.closeDelete(c.paneId);
  }

  /** The red button: the shell runs the confirmed line exactly as typed, if it is still unchanged. */
  confirmRun(): void {
    const c = this.state.deleteConfirm;
    const session = c ? this.sessions.get(c.paneId) : undefined;
    if (!c || !session || c.busy) return;
    const same = session.getPromptInput() === c.line && session.getPromptRest() === c.rest;
    this.guards.get(c.paneId)?.guard.disarm();
    this.closeDelete(c.paneId);
    if (same) session.sendUnguarded("\r");
    else this.showToast(t("delete.lineChanged"));
  }

  /** "Move to Trash" (Recycle Bin on Windows): only for a target Agni Forge resolved; never a permanent delete. */
  async confirmTrash(): Promise<void> {
    const c = this.state.deleteConfirm;
    const session = c ? this.sessions.get(c.paneId) : undefined;
    if (!c || !session || c.busy || c.mode !== "resolved" || !c.plan || !c.target || !c.plan.canTrash) return;
    this.set({ deleteConfirm: { ...c, busy: true } });
    try {
      await api.deleteTrash(c.cwd, c.target, c.plan.kind);
      this.guards.get(c.paneId)?.guard.disarm();
      if (session.getPromptInput() === c.line) session.sendUnguarded(eraseLineBytes(c.line));
      this.showToast(t(this.state.platform === "windows" ? "delete.doneRecycle" : "delete.doneTrash", { name: c.plan.name }));
    } catch (err) {
      this.showToast(errorText(err));
    }
    this.closeDelete(c.paneId);
  }

  // ----- Command Composer -----

  toggleComposer(force?: boolean): void {
    const next = force ?? !this.state.composerOpen;
    this.set({ composerOpen: next });
    if (!next) this.focusSoon();
  }

  // ----- System sync -----

  private systemSig = "";
  private screenReader = false;

  private async syncSystem(): Promise<void> {
    const s = this.state.settings;
    const platform = this.state.platform;
    const shortcuts = effectiveBindings(s.keybindings, platform);
    const text: Record<string, { label: string; shortcut: string }> = {};
    for (const a of ACTIONS) text[a] = { label: tk(`action.${a}`), shortcut: normalizeKey(shortcuts[a] || "", platform) ?? "" };
    for (const k of ["about", "services", "hide", "hideOthers", "showAll", "shell", "edit", "view", "window", "minimize", "zoom", "fullscreen", "secureKeyboardEntry"]) {
      text[`menu.${k}`] = { label: tk(`menu.${k}`), shortcut: "" };
    }
    text.copy = { label: t("common.copy"), shortcut: "" };
    text.paste = { label: t("common.paste"), shortcut: "" };
    const profiles: [string, string][] = s.profiles.map((p) => [p.id, p.name]);
    const sig = JSON.stringify([text, s.secureKeyboardEntry, s.backgroundBlur, profiles, s.screenReaderMode]);
    if (sig === this.systemSig) return;
    this.systemSig = sig;
    const calls: Promise<unknown>[] = [
      api.profilesChanged(profiles, t("action.newWindow"), t("action.newTab")),
      api.setBlur(s.backgroundBlur),
      this.refreshScreenReader(),
    ];
    if (platform === "macos") calls.push(api.menuUpdate(text, s.secureKeyboardEntry), api.secureInput(s.secureKeyboardEntry));
    await Promise.all(calls.map((c) => c.catch(() => {})));
  }

  private async refreshScreenReader(): Promise<void> {
    const mode = this.state.settings.screenReaderMode;
    const on = mode === "on" || (mode === "auto" && (await api.screenReaderActive().catch(() => false)));
    if (on === this.screenReader) return;
    this.screenReader = on;
    for (const x of this.sessions.values()) x.setScreenReaderMode(on);
  }

  private async commandFinished(session: Session, ms: number, code: number): Promise<void> {
    if (!this.state.settings.notifyLongCommands || ms < 10_000 || document.hasFocus()) return;
    try {
      let ok = await isPermissionGranted();
      if (!ok) ok = (await requestPermission()) === "granted";
      if (!ok) return;
      const tab = this.state.tabs.find((x) => L.contains(x.root, session.id));
      const seconds = Math.round(ms / 1000);
      sendNotification({
        title: tab ? this.tabTitle(tab) : "Agni Forge",
        body: code === 0 ? t("notify.done", { seconds }) : t("notify.failed", { seconds, code }),
      });
    } catch {
      // Notifications are optional.
    }
  }

  // ----- Session restore -----

  private sessionTimer = 0;

  private scheduleSessionSave(): void {
    clearTimeout(this.sessionTimer);
    this.sessionTimer = window.setTimeout(() => void this.saveSessionNow(), 600);
  }

  private async refreshWindowBounds(): Promise<boolean> {
    try {
      const w = getCurrentWindow();
      if (await w.isMinimized()) return false;
      const [maximized, fullscreen, scale, pos, size] = await Promise.all([
        w.isMaximized(),
        w.isFullscreen(),
        w.scaleFactor(),
        w.outerPosition(),
        w.innerSize(),
      ]);
      const s = scale || 1;
      const lp = pos.toLogical(s);
      const ls = size.toLogical(s);
      let changed =
        maximized !== this.windowFlags.maximized ||
        fullscreen !== this.windowFlags.fullscreen;
      this.windowFlags = { maximized, fullscreen };
      if (!maximized && !fullscreen && ls.width >= 480 && ls.height >= 300 && lp.x > -30_000 && lp.y > -30_000) {
        const nextNormal = {
          x: Math.round(lp.x),
          y: Math.round(lp.y),
          width: Math.round(ls.width),
          height: Math.round(ls.height),
        };
        if (
          !this.normalBounds ||
          this.normalBounds.x !== nextNormal.x ||
          this.normalBounds.y !== nextNormal.y ||
          this.normalBounds.width !== nextNormal.width ||
          this.normalBounds.height !== nextNormal.height
        ) {
          this.normalBounds = nextNormal;
          changed = true;
        }
      }
      return changed;
    } catch {
      return false;
    }
  }

  layout(): SavedLayout {
    const panes: Record<string, SavedPane> = {};
    for (const [id, s] of this.sessions) panes[id] = { profile: s.profile.id, cwd: s.cwd };
    const bounds = this.normalBounds ? { ...this.normalBounds, ...this.windowFlags } : undefined;
    return {
      version: 2,
      activeTab: Math.max(0, this.state.tabs.findIndex((x) => x.id === this.state.activeTab)),
      tabs: this.state.tabs.map((x) => ({ root: x.root, active: x.active, title: x.title, icon: x.icon, color: x.color })),
      panes,
      sidebar: {
        open: this.state.sidebarOpen,
        pinnedRoot: this.state.sidebarPinnedRoot,
        width: this.state.sidebarWidth,
      },
      ...(bounds ? { bounds } : {}),
    };
  }

  private async saveSessionNow(): Promise<void> {
    if (!this.state.ready || this.state.tabs.length === 0) return;
    await this.refreshWindowBounds();
    await api.saveSession(this.layout()).catch(() => {});
  }

  restore(raw: unknown): boolean {
    const saved = parseLayout(raw);
    if (!saved) return false;
    const tabs: Tab[] = [];
    for (const st of saved.tabs) {
      const ids = new Map<string, string>();
      for (const old of L.leaves(st.root)) {
        const pane = saved.panes[old];
        const profile = this.profile(pane?.profile);
        if (!profile) continue;
        ids.set(old, this.makeSession(profile, pane?.cwd ?? "").id);
      }
      const root = renameLeaves(st.root, ids, () => newId("s"));
      if (!root) continue;
      const leaves = L.leaves(root);
      tabs.push({ id: newId("t"), root, active: ids.get(st.active) ?? leaves[0], zoomed: null, title: st.title, icon: st.icon, color: st.color });
    }
    if (tabs.length === 0) return false;
    if (saved.bounds) {
      this.normalBounds = {
        x: saved.bounds.x,
        y: saved.bounds.y,
        width: saved.bounds.width,
        height: saved.bounds.height,
      };
      this.windowFlags = {
        maximized: saved.bounds.maximized,
        fullscreen: saved.bounds.fullscreen,
      };
    }
    const patch: Partial<State> = { tabs, activeTab: tabs[Math.min(saved.activeTab, tabs.length - 1)].id };
    if (saved.sidebar) {
      patch.sidebarOpen = saved.sidebar.open;
      patch.sidebarPinnedRoot = saved.sidebar.pinnedRoot;
      patch.sidebarWidth = saved.sidebar.width;
      if (saved.sidebar.pinnedRoot) {
        patch.recentProjects = [
          saved.sidebar.pinnedRoot,
          ...this.state.recentProjects.filter((p) => p !== saved.sidebar!.pinnedRoot),
        ].slice(0, 12);
      }
    }
    this.set(patch);
    this.focusSoon();
    return true;
  }

  tabTitle(tab: Tab): string {
    if (tab.title) return tab.title;
    const s = this.sessions.get(tab.active);
    if (!s) return "";
    if (s.title) return s.title;
    if (s.cwd) return baseName(s.cwd);
    return s.profile.name;
  }

  private updateWindowTitle(): void {
    const tab = this.tab;
    const name = this.state.info?.dev ? "Agni Forge DEV" : "Agni Forge";
    const title = tab ? `${this.tabTitle(tab)} — ${name}` : name;
    void getCurrentWindow().setTitle(title).catch(() => {});
  }

  focusSoon(): void {
    requestAnimationFrame(() => {
      if (this.state.overlay === "none" && !this.state.dialog && !this.state.renaming && !this.state.preview && !this.state.composerOpen) {
        this.session?.focus();
      }
    });
  }

  // ----- Overlays, dialogs, menus -----

  openOverlay(overlay: Overlay, section?: string, paletteMode: PaletteMode = "all"): void {
    this.set({ overlay, paletteMode, menu: null, settingsSection: section ?? this.state.settingsSection, autocomplete: EMPTY_AC });
  }

  closeOverlay(): void {
    this.set({ overlay: "none", editingWorkflow: null });
    this.focusSoon();
  }

  setSettingsSection(section: string): void {
    this.set({ settingsSection: section });
  }

  setSearching(on: boolean, allPanes = false): void {
    if (!on) this.session?.clearSearch();
    this.set({ searching: on, searchAllPanes: on ? allPanes : false });
    if (!on) this.focusSoon();
  }

  confirm(d: Omit<Dialog, "resolve">): Promise<boolean> {
    return new Promise((resolve) => {
      this.set({
        dialog: {
          ...d,
          resolve: (ok) => {
            this.set({ dialog: null });
            this.focusSoon();
            resolve(ok);
          },
        },
      });
    });
  }

  private async confirmPaste(text: string): Promise<boolean> {
    if (!this.state.settings.confirmPaste) return true;
    const why = pasteWarning(text);
    if (!why) return true;
    const lines = text.replace(/[\r\n]+$/, "").split(/\r?\n|\r/);
    const preview = lines.slice(0, 12).join("\n") + (lines.length > 12 ? "\n…" : "");
    return this.confirm({
      title: why === "lines" ? t("paste.linesTitle", { count: lines.length }) : t("paste.sudoTitle"),
      body: t("paste.body"),
      detail: preview,
      ok: t("paste.ok"),
    });
  }

  showMenu(menu: Menu | null): void {
    this.set({ menu });
  }

  private paneMenu(id: string, x: number, y: number): void {
    this.focusPane(id);
    const s = this.sessions.get(id);
    if (!s) return;
    this.showMenu({
      x,
      y,
      items: [
        { label: t("common.copy"), run: () => void s.copySelection() },
        { label: t("common.paste"), run: () => void s.pasteFromClipboard() },
        "separator",
        { label: t("action.splitRight"), run: () => void this.split("row") },
        { label: t("action.splitDown"), run: () => void this.split("column") },
        { label: t("action.toggleBroadcast"), run: () => this.toggleBroadcast() },
        "separator",
        { label: t("action.find"), run: () => this.setSearching(true) },
        { label: t("action.openWorkflows"), run: () => this.openOverlay("palette", undefined, "workflows") },
        { label: s.incognito ? t("pane.incognitoOff") : t("pane.incognitoOn"), run: () => this.toggleIncognito(id) },
        { label: t("pane.exportOutput"), run: () => void this.exportActiveOutput(s) },
        { label: t("action.clear"), run: () => s.clear() },
        "separator",
        { label: t("action.closePane"), run: () => void this.closePane(id), danger: true },
      ],
    });
  }

  async exportActiveOutput(s = this.session): Promise<void> {
    if (!s) return;
    const dir = s.cwd || this.state.info?.home || "";
    if (!dir) return;
    const sep = dir.includes("\\") ? "\\" : "/";
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const outPath = `${dir.replace(/[\\/]+$/, "")}${sep}ks-forge-output-${stamp}.log`;
    try {
      await api.exportTextFile(outPath, s.exportScrollbackText());
      this.showToast(t("toast.exported", { path: baseName(outPath) }));
    } catch (e) {
      this.showToast(errorText(e));
    }
  }

  showToast(text: string): void {
    clearTimeout(this.toastTimer);
    this.set({ toast: text });
    this.toastTimer = window.setTimeout(() => this.set({ toast: null }), 4000);
  }

  // ----- Keyboard and actions -----

  private onKey(e: KeyboardEvent): void {
    if (e.isComposing) return;
    const combo = fromEvent(e);
    if (!combo) return;
    const inTerminal = e.target instanceof HTMLElement && !!e.target.closest(".terminal-surface");
    if (this.state.platform === "windows" && inTerminal && this.state.overlay === "none") {
      const s = this.state.settings;
      if (combo === "ctrl+c" && s.ctrlCCopies && this.session?.term.hasSelection()) {
        e.preventDefault();
        e.stopPropagation();
        void this.session.copySelection().then(() => this.session?.term.clearSelection());
        return;
      }
      if (combo === "ctrl+v" && s.ctrlVPastes) {
        e.preventDefault();
        e.stopPropagation();
        void this.session?.pasteFromClipboard();
        return;
      }
    }
    const action = this.table.get(combo);
    const overlayOpen = this.state.overlay !== "none" || this.state.dialog !== null || this.state.renaming !== null;
    if (e.key === "Escape" && this.state.menu) {
      e.preventDefault();
      this.showMenu(null);
      return;
    }
    if (e.key === "Escape" && this.state.preview && this.state.overlay === "none") {
      e.preventDefault();
      this.closePreview();
      return;
    }
    // Nothing behind a dialog can be used, so no shortcut may act there.
    if (!action || (modalOpen() && action !== "quit")) return;
    const el = e.target instanceof HTMLElement ? e.target : null;
    const typing = !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable) && !el.closest(".terminal-surface");
    const allowed: ActionId[] = ["palette", "openWorkflows", "cheatSheet", "toggleSidebar", "focusFileFilter", "toggleComposer", "openSettings", "quit"];
    if ((overlayOpen || typing) && !allowed.includes(action)) return;
    if (action === "copy" && !this.session?.term.hasSelection()) return;
    e.preventDefault();
    e.stopPropagation();
    void this.run(action);
  }

  async run(action: ActionId | string): Promise<void> {
    const s = this.session;
    const tab = this.tab;
    this.showMenu(null);
    if (/^goToTab[1-9]$/.test(action)) {
      const n = Number(action.slice(7));
      const tabs = this.state.tabs;
      const target = n === 9 ? tabs[tabs.length - 1] : tabs[n - 1];
      if (target) this.selectTab(target.id);
      return;
    }
    switch (action) {
      case "newTab": return this.newTab();
      case "newWindow": return void api.newWindow(this.currentFolder()).catch((e) => this.showToast(errorText(e)));
      case "closePane": return tab ? this.closePane(tab.active) : undefined;
      case "closeTab": return this.closeTab();
      case "reopenClosedTab": return this.reopenClosedTab();
      case "splitRight": return void this.split("row");
      case "splitDown": return void this.split("column");
      case "focusLeft": return this.moveFocus("left");
      case "focusRight": return this.moveFocus("right");
      case "focusUp": return this.moveFocus("up");
      case "focusDown": return this.moveFocus("down");
      case "resizeLeft": return this.resizePane("left");
      case "resizeRight": return this.resizePane("right");
      case "resizeUp": return this.resizePane("up");
      case "resizeDown": return this.resizePane("down");
      case "zoomPane": return this.toggleZoom();
      case "equalizePanes": return tab ? this.patchTab(tab.id, { root: L.equalize(tab.root) }) : undefined;
      case "toggleBroadcast": return this.toggleBroadcast();
      case "toggleSidebar": return this.toggleSidebar();
      case "focusFileFilter": return this.focusFileFilter();
      case "toggleComposer": return this.toggleComposer();
      case "nextTab":
      case "prevTab": {
        const tabs = this.state.tabs;
        const i = tabs.findIndex((x) => x.id === this.state.activeTab);
        const next = tabs[(i + (action === "nextTab" ? 1 : -1) + tabs.length) % tabs.length];
        if (next) this.selectTab(next.id);
        return;
      }
      case "moveTabLeft":
      case "moveTabRight": {
        const i = this.state.tabs.findIndex((x) => x.id === this.state.activeTab);
        return this.moveTab(i, i + (action === "moveTabLeft" ? -1 : 1));
      }
      case "renameTab": return tab ? this.set({ renaming: tab.id }) : undefined;
      case "duplicateTab": return this.duplicateTab();
      case "palette":
        return this.state.overlay === "palette" && this.state.paletteMode === "all"
          ? this.closeOverlay()
          : this.openOverlay("palette", undefined, "all");
      case "cheatSheet":
        return this.state.overlay === "cheatsheet" ? this.closeOverlay() : this.openOverlay("cheatsheet");
      case "openWorkflows":
        return this.state.overlay === "palette" && this.state.paletteMode === "workflows"
          ? this.closeOverlay()
          : this.openOverlay("palette", undefined, "workflows");
      case "find": return this.setSearching(true, false);
      case "searchAllPanes": return this.setSearching(true, true);
      case "copy": return s?.copySelection();
      case "paste": return s?.pasteFromClipboard();
      case "selectAll": return s?.term.selectAll();
      case "clear": return s?.clear();
      case "scrollToTop": return s?.term.scrollToTop();
      case "scrollToBottom": return s?.term.scrollToBottom();
      case "prevPrompt": return s?.jumpPrompt(-1);
      case "nextPrompt": return s?.jumpPrompt(1);
      case "prevError": return void (s?.jumpError(-1) || this.showToast(t("toast.noError")));
      case "nextError": return void (s?.jumpError(1) || this.showToast(t("toast.noError")));
      case "fontBigger":
      case "fontSmaller":
      case "fontReset": {
        const delta = action === "fontReset" ? 0 : this.state.fontDelta + (action === "fontBigger" ? 1 : -1);
        this.set({ fontDelta: delta });
        const size = this.effective().fontSize;
        for (const x of this.sessions.values()) x.setFontSize(size);
        return;
      }
      case "openSettings": return this.state.overlay === "settings" ? this.closeOverlay() : this.openOverlay("settings");
      case "openSettingsFile": return api.openSettingsFile().catch((e) => this.showToast(errorText(e)));
      case "nextTheme": {
        const all = this.allThemes();
        const i = all.findIndex((x) => x.id === this.theme.id);
        const next = all[(i + 1) % all.length];
        this.updateSettings({ followSystem: false, theme: next.id });
        this.showToast(t("toast.theme", { name: next.name }));
        return;
      }
      case "checkUpdates":
        this.openOverlay("settings", "updates");
        await this.updates.checkNow();
        if (this.updates.getState().status === "available" && !modalOpen()) openUpdateDialog(this.updates);
        return;
      case "quit": return this.quit();
    }
  }

  text(key: TextKey, params?: Record<string, string | number>): string {
    return t(key, params);
  }
}

/** A dropped file's path, quoted for the shell. */
export function quotePath(path: string, platform: Platform): string {
  if (platform === "windows") return /[\s&()^%!;,]/.test(path) ? `"${path}"` : path;
  return /^[A-Za-z0-9_./~+-]+$/.test(path) ? path : `'${path.replace(/'/g, "'\\''")}'`;
}

export const app = new App();
