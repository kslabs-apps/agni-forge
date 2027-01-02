// The app's commands (src-tauri/src/lib.rs), typed. Errors from Rust are message codes.

import { invoke, Channel } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { UpdatesState } from "ks-utility";
import type { FoundShell } from "./settings.ts";
import type { Platform } from "./keys.ts";
import type { GitSummary, TreeEntry } from "./virtualTree.ts";

export interface AppInfo {
  version: string;
  platform: Platform;
  home: string;
  settingsPath: string;
  repo: string;
  elevated: boolean;
  /** The DEV variant, installed beside the production app. */
  dev: boolean;
}

/** What a window was opened with (src-tauri/src/wins.rs). */
export interface WindowRequest {
  cwd: string | null;
  profile: string | null;
  cmd: string[] | null;
  layout: unknown;
}

export interface SpawnSpec {
  program: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  shellIntegration: boolean;
  cols: number;
  rows: number;
}

export interface SpawnResult {
  id: number;
  nonce: string | null;
}

/** What deleting one named folder or file would remove (src-tauri/src/delete.rs). */
export interface DeletePlan {
  path: string;
  name: string;
  kind: "dir" | "file" | "symlink";
  files: number;
  folders: number;
  /** Counting stopped at a limit: the numbers are "at least". */
  truncated: boolean;
  firstFiles: string[];
  canTrash: boolean;
}

export interface DirPage {
  path: string;
  entries: TreeEntry[];
  total: number;
  hasMore: boolean;
  nextOffset: number;
}

export interface SearchHit {
  path: string;
  relPath: string;
  name: string;
  kind: "dir" | "file";
  score: number;
}

export interface SearchBatch {
  hits: SearchHit[];
  done: boolean;
}

export interface TreeChangeEvent {
  dirs: string[];
  gitChanged: boolean;
}

export interface FilePreviewData {
  path: string;
  kind: "text" | "image" | "binary";
  content: string;
  mime: string;
  size: number;
  truncated: boolean;
  totalLines: number;
  extension: string;
  sha256: string;
}

export interface GitRefs {
  branches: string[];
  tags: string[];
  remotes: string[];
  changedFiles: string[];
}

export interface ProjectRecipe {
  id: string;
  name: string;
  command: string;
  description: string;
  source: "npm" | "cargo" | "make" | "just" | "python" | "project";
  cwd: string;
}

export interface ProjectRecipesResult {
  root: string;
  recipes: ProjectRecipe[];
  projectWorkflowsJson: string | null;
}

export interface HistoryEntry {
  command: string;
  cwd: string;
  exitCode: number;
  durationMs: number;
  timestampMs: number;
  shell: string;
}

export interface RankedHistory {
  command: string;
  cwd: string;
  exitCode: number;
  count: number;
  lastMs: number;
  score: number;
}

export interface PathCandidate {
  label: string;
  insert: string;
  kind: "dir" | "file";
}

export type LedgerNoteKind = "bug" | "ux_polish" | "idea";

export interface LedgerNote {
  id: string;
  ts: number;
  kind: LedgerNoteKind;
  status: "open" | "harvested";
  screenId: string;
  text: string;
}

export interface LedgerStatus {
  enabled: boolean;
  faultCount: number;
  openNoteCount: number;
  dir: string;
}

/** Raw channel data arrives as an ArrayBuffer in WebKit; other web views may hand a typed
 *  array, a plain array of numbers, or an object with numbered keys. */
export function toBytes(m: unknown): Uint8Array {
  if (m instanceof ArrayBuffer || Object.prototype.toString.call(m) === "[object ArrayBuffer]") return new Uint8Array(m as ArrayBuffer);
  if (ArrayBuffer.isView(m)) return new Uint8Array(m.buffer, m.byteOffset, m.byteLength);
  if (Array.isArray(m)) return Uint8Array.from(m as number[]);
  if (typeof m === "string") return new TextEncoder().encode(m);
  if (m && typeof m === "object") return Uint8Array.from(Object.values(m as Record<string, number>));
  return new Uint8Array();
}

export const api = {
  appInfo: () => invoke<AppInfo>("app_info"),
  shells: () => invoke<FoundShell[]>("shells_detect"),
  spawn(spec: SpawnSpec, onData: (bytes: Uint8Array) => void): Promise<SpawnResult> {
    const output = new Channel<unknown>();
    output.onmessage = (m) => {
      onData(toBytes(m));
    };
    return invoke<SpawnResult>("pty_spawn", { spec, output });
  },
  write: (id: number, data: string) => invoke<void>("pty_write", { id, data }),
  ackPty: (id: number, bytes: number) => invoke<void>("pty_ack", { id, bytes }),
  resize: (id: number, cols: number, rows: number) => invoke<void>("pty_resize", { id, cols, rows }),
  kill: (id: number) => invoke<void>("pty_kill", { id }),
  busy: (ids: number[]) => invoke<number[]>("pty_busy", { ids }),
  busyAny: () => invoke<boolean>("pty_busy_any"),
  echoEnabled: (id: number) => invoke<boolean>("pty_echo_enabled", { id }),
  windowRequest: () => invoke<WindowRequest>("window_request"),
  newWindow: (cwd?: string, profile?: string) => invoke<string>("window_new", { cwd: cwd || null, profile: profile || null }),
  saveSession: (layout: unknown) => invoke<void>("session_save", { layout }),
  quitApp: () => invoke<void>("app_quit"),
  menuUpdate: (text: Record<string, { label: string; shortcut: string }>, secure: boolean) => invoke<void>("menu_update", { text, secure }),
  profilesChanged: (profiles: [string, string][], newWindow: string, newTab: string) => invoke<void>("profiles_changed", { profiles, newWindow, newTab }),
  secureInput: (on: boolean) => invoke<void>("secure_input", { on }),
  setBlur: (on: boolean) => invoke<void>("window_set_blur", { on }),
  screenReaderActive: () => invoke<boolean>("screen_reader_active"),
  runElevated: (profile: string) => invoke<boolean>("run_elevated", { profile }),
  setMaxButtonRect: (left: number, top: number, right: number, bottom: number) =>
    invoke<void>("window_max_button_rect", { left, top, right, bottom }),
  readSettings: () => invoke<string | null>("settings_read"),
  writeSettings: (text: string) => invoke<void>("settings_write", { text }),
  openSettingsFile: () => invoke<void>("settings_open_file"),
  openUrl: (url: string) => invoke<void>("open_url", { url }),
  openPath: (path: string) => invoke<void>("open_path", { path }),
  revealInFileManager: (path: string) => invoke<void>("reveal_in_file_manager", { path }),
  clipboardRead: () => invoke<string>("clipboard_read"),
  clipboardWrite: (text: string) => invoke<void>("clipboard_write", { text }),
  updateState: () => invoke<UpdatesState>("update_state"),
  updateOpened: () => invoke<boolean>("update_opened"),
  updateLater: () => invoke<void>("update_later"),
  updateSetAutomatic: (on: boolean) => invoke<UpdatesState>("update_set_automatic", { on }),
  updateCheck: () => invoke<UpdatesState>("update_check"),
  updateDownload: () => invoke<boolean>("update_download"),
  updateInstall: () => invoke<number | null>("update_install"),
  updateKeepOpen: () => invoke<UpdatesState>("update_keep_open"),
  updateNotNow: () => invoke<UpdatesState>("update_not_now"),
  updateOpenNotes: () => invoke<void>("update_open_notes"),
  updateDismissRolledBack: () => invoke<UpdatesState>("update_dismiss_rolled_back"),
  startupConfirmed: () => invoke<void>("startup_confirmed"),
  // Project Folder Tree, Preview & Git
  treeFindRoot: (cwd: string) => invoke<string>("tree_find_root", { cwd }),
  treeListDir: (path: string, showHidden: boolean, offset = 0, limit = 500) =>
    invoke<DirPage>("tree_list_dir", { path, showHidden, offset, limit }),
  treeSearchFiles: (root: string, query: string, showHidden: boolean, respectGitignore: boolean, limit = 500) =>
    invoke<SearchHit[]>("tree_search_files", { root, query, showHidden, respectGitignore, limit }),
  treeSearchStream(
    root: string,
    query: string,
    showHidden: boolean,
    respectGitignore: boolean,
    limit: number,
    onBatch: (batch: SearchBatch) => void,
  ): Promise<void> {
    const ch = new Channel<SearchBatch>();
    ch.onmessage = onBatch;
    return invoke<void>("tree_search_stream", { root, query, showHidden, respectGitignore, limit, onBatch: ch });
  },
  treeSearchCancel: () => invoke<void>("tree_search_cancel"),
  treeWatchSet: (root: string | null, dirs: string[]) => invoke<void>("tree_watch_set", { root, dirs }),
  treeReadPreview: (path: string) => invoke<FilePreviewData>("tree_read_preview", { path }),
  treeCreateEntry: (parent: string, name: string, isDir: boolean) => invoke<string>("tree_create_entry", { parent, name, isDir }),
  treeRenameEntry: (path: string, newName: string) => invoke<string>("tree_rename_entry", { path, newName }),
  treeDeleteEntry: (path: string) => invoke<void>("tree_delete_entry", { path }),
  treeDirFingerprints: (paths: string[]) => invoke<[string, number][]>("tree_dir_fingerprints", { paths }),
  pathsExist: (baseDir: string, candidates: string[]) => invoke<string[]>("paths_exist", { baseDir, candidates }),
  gitStatus: (path: string) => invoke<GitSummary>("git_status", { path }),
  gitRefs: (path: string) => invoke<GitRefs>("git_refs", { path }),
  // Workflows, Recipes, Workspaces & SSH
  readWorkflows: () => invoke<string | null>("workflows_read"),
  writeWorkflows: (text: string) => invoke<void>("workflows_write", { text }),
  readWorkspaces: () => invoke<string | null>("workspaces_read"),
  writeWorkspaces: (text: string) => invoke<void>("workspaces_write", { text }),
  discoverRecipes: (path: string) => invoke<ProjectRecipesResult>("recipes_discover", { path }),
  sshHosts: () => invoke<string[]>("ssh_hosts"),
  // Command History & Autocomplete
  historyRecord: (command: string, cwd: string, exitCode: number, durationMs: number, shell: string, maxEntries: number) =>
    invoke<boolean>("history_record", { command, cwd, exitCode, durationMs, shell, maxEntries }),
  historyQuery: (query: string, cwd: string, limit = 30, onlyPrefix = false) =>
    invoke<RankedHistory[]>("history_query", { query, cwd, limit, onlyPrefix }),
  historyRecent: (limit = 100) => invoke<HistoryEntry[]>("history_recent", { limit }),
  historyClear: () => invoke<void>("history_clear"),
  historyImportShells: () => invoke<number>("history_import_shells"),
  openPrivacySettings: () => invoke<void>("open_privacy_settings"),
  deletePlan: (cwd: string, target: string) => invoke<DeletePlan>("delete_plan", { cwd, target }),
  deleteTrash: (cwd: string, target: string, kind: string) => invoke<void>("delete_trash", { cwd, target, kind }),
  completePaths: (cwd: string, partial: string, dirsOnly = false, limit = 80) =>
    invoke<PathCandidate[]>("complete_paths", { cwd, partial, dirsOnly, limit }),
  completeCommands: () => invoke<string[]>("complete_commands"),
  exportTextFile: (path: string, content: string) => invoke<void>("export_text_file", { path, content }),
  ledgerStatus: () => invoke<LedgerStatus>("ledger_status"),
  ledgerSetEnabled: (enabled: boolean) => invoke<void>("ledger_set_enabled", { enabled }),
  ledgerAddNote: (kind: LedgerNoteKind, screenId: string, text: string) =>
    invoke<LedgerNote>("ledger_add_note", { kind, screenId, text }),
  ledgerListNotes: () => invoke<LedgerNote[]>("ledger_list_notes"),
};

export function onPtyExit(f: (e: { id: number; code: number }) => void): Promise<UnlistenFn> {
  return listen<{ id: number; code: number }>("pty-exit", (e) => f(e.payload));
}

export function onSettingsFile(f: (text: string) => void): Promise<UnlistenFn> {
  return listen<string>("settings-file-changed", (e) => f(e.payload));
}

export function onWorkflowsFile(f: (text: string) => void): Promise<UnlistenFn> {
  return listen<string>("workflows-file-changed", (e) => f(e.payload));
}

/**
 * Another window changed the workflows. Listened to on this window only: `workflows_write` leaves
 * the writer out, and a global `listen` would hear its own save anyway (FG-038).
 */
export function onWorkflowsSynced(f: (text: string) => void): Promise<UnlistenFn> {
  return getCurrentWebviewWindow().listen<string>("workflows-synced", (e) => f(e.payload));
}

/** What the Updates section and the pop-up show changed; the same for every window. */
export function onUpdateState(f: (state: UpdatesState) => void): Promise<UnlistenFn> {
  return listen<UpdatesState>("update-state", (e) => f(e.payload));
}

/** Menu commands go to the window in front only. */
export function onMenu(f: (id: string) => void): Promise<UnlistenFn> {
  return getCurrentWebviewWindow().listen<string>("menu-action", (e) => f(e.payload));
}

/** A folder or profile to open here (Dock menu, Finder, a second launch on Windows). */
export function onOpenRequest(f: (r: WindowRequest) => void): Promise<UnlistenFn> {
  return getCurrentWebviewWindow().listen<WindowRequest>("open-request", (e) => f(e.payload));
}

/**
 * Another window changed the settings. Listened to on this window only: `settings_write` leaves the
 * writer out, but a global `listen` hears every window's events, so a save of this window came back
 * late and could undo a newer choice (English went back to Hindi, FG-038).
 */
export function onSettingsSynced(f: (text: string) => void): Promise<UnlistenFn> {
  return getCurrentWebviewWindow().listen<string>("settings-synced", (e) => f(e.payload));
}

/** OS filesystem watch event for the Project Folder Tree (debounced 250 ms). */
export function onTreeFsChanged(f: (ev: TreeChangeEvent) => void): Promise<UnlistenFn> {
  return listen<TreeChangeEvent>("tree-fs-changed", (e) => f(e.payload));
}
