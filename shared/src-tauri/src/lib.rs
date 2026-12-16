//! KS Forge: the Tauri side. Terminal sessions (PTY / ConPTY), the shells found here, shell
//! integration, the settings file, the clipboard, links and app updates. Everything the
//! user sees is in the interface (`shared/src`).

mod complete;
mod delete;
mod fs_search;
mod fs_tree;
mod fs_watch;
mod git_status;
mod history;
mod integration;
pub mod msg;
mod pty;
pub mod recipes;
mod selftest_fs;
mod session_store;
mod settings;
mod shells;
mod system;
mod updates;
mod watched_file;
mod wins;

// Code for one system lives in its platform folder (KS-Suite specs/platform-folders.md).
#[cfg(target_os = "macos")]
#[path = "../../../desktop/mac/src/platform.rs"]
mod platform;
#[cfg(windows)]
#[path = "../../../desktop/windows/src/platform.rs"]
mod platform;
#[cfg(not(any(target_os = "macos", windows)))]
mod platform {
    pub fn window_builder<'a, M: tauri::Manager<tauri::Wry>>(
        b: tauri::WebviewWindowBuilder<'a, tauri::Wry, M>,
    ) -> tauri::WebviewWindowBuilder<'a, tauri::Wry, M> {
        b
    }
    pub fn install_window_hooks(_win: &tauri::WebviewWindow) {}
    pub fn blur_effects() -> tauri::utils::config::WindowEffectsConfig {
        tauri::utils::config::WindowEffectsConfig::default()
    }
    pub fn screen_reader_active() -> bool {
        false
    }
    pub fn open_privacy_settings() -> std::io::Result<()> {
        Err(std::io::Error::other("macOS only"))
    }
    pub fn trash_item(_path: &std::path::Path) -> Result<(), crate::msg::Msg> {
        Err(crate::msg!("error.trashUnavailable"))
    }
    pub fn self_check() -> String {
        String::new()
    }
    pub fn reveal_in_file_manager(path: &std::path::Path) -> std::io::Result<()> {
        let dir = if path.is_dir() { path } else { path.parent().unwrap_or(path) };
        std::process::Command::new("xdg-open").arg(dir).spawn().map(|_| ())
    }
}

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use ks_utility::app_update::confirm;
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::msg::Msg;

struct App {
    ptys: Arc<pty::Ptys>,
    windows: wins::Windows,
    session: session_store::SessionStore,
    settings: Arc<settings::SettingsFile>,
    workflows: Arc<watched_file::WatchedFile>,
    workspaces: Arc<watched_file::WatchedFile>,
    history: Arc<history::HistoryStore>,
    tree_watcher: fs_watch::TreeWatcher,
    search_gen: Arc<AtomicU64>,
    focused: Arc<AtomicBool>,
    sidebar_visible: AtomicBool,
    updater: updates::Updater,
    home: PathBuf,
    integration_dir: PathBuf,
    version: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: String,
    platform: &'static str,
    home: String,
    settings_path: String,
    repo: &'static str,
    /// Windows: this copy was started elevated for an administrator profile.
    elevated: bool,
    /// The DEV variant (identifier com.ks.forge.dev): installs beside the production app.
    dev: bool,
}

#[tauri::command]
fn app_info(handle: AppHandle, app: State<App>) -> AppInfo {
    let platform = if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    };
    AppInfo {
        version: app.version.clone(),
        platform,
        home: app.home.to_string_lossy().into_owned(),
        settings_path: app.settings.path().to_string_lossy().into_owned(),
        repo: updates::REPO,
        elevated: std::env::args().any(|a| a == "--elevated"),
        dev: is_dev(&handle),
    }
}

/// The DEV variant, built with `tauri.dev.conf.json`: its own identifier, so its own settings,
/// data, single-instance key and installed copy, beside the production app.
fn is_dev(handle: &AppHandle) -> bool {
    handle.config().identifier.ends_with(".dev")
}

#[tauri::command]
async fn shells_detect() -> Vec<shells::FoundShell> {
    tauri::async_runtime::spawn_blocking(shells::detect).await.unwrap_or_default()
}

#[tauri::command]
fn pty_spawn(handle: AppHandle, app: State<App>, spec: pty::SpawnSpec, output: Channel<InvokeResponseBody>) -> Result<u32, Msg> {
    let ctx = pty::Context { home: &app.home, integration_dir: &app.integration_dir, version: &app.version };
    app.ptys.spawn(
        &spec,
        &ctx,
        move |bytes| {
            let _ = output.send(InvokeResponseBody::Raw(bytes));
        },
        move |exit| {
            let _ = handle.emit("pty-exit", exit);
        },
    )
}

#[tauri::command]
fn pty_write(app: State<App>, id: u32, data: String) -> Result<(), Msg> {
    app.ptys.write(id, data.as_bytes())
}

#[tauri::command]
fn pty_resize(app: State<App>, id: u32, cols: u16, rows: u16) -> Result<(), Msg> {
    app.ptys.resize(id, cols, rows)
}

#[tauri::command]
fn pty_kill(app: State<App>, id: u32) {
    app.ptys.kill(id);
}

#[tauri::command]
fn pty_busy(app: State<App>, ids: Vec<u32>) -> Vec<u32> {
    app.ptys.busy(&ids)
}

/// Whether any window has a program running in front, for Quit.
#[tauri::command]
fn pty_busy_any(app: State<App>) -> bool {
    !app.ptys.busy(&app.ptys.ids()).is_empty()
}

/// Whether PTY echo is on (false during password prompts on Unix).
#[tauri::command]
fn pty_echo_enabled(app: State<App>, id: u32) -> bool {
    app.ptys.echo_enabled(id)
}

#[tauri::command]
fn window_request(window: tauri::WebviewWindow, app: State<App>) -> wins::Request {
    app.windows.take(window.label())
}

/// Async on purpose: a synchronous command runs on the main thread, and creating a window
/// there deadlocks on Windows (Tauri's documented limit).
#[tauri::command]
async fn window_new(handle: AppHandle, app: State<'_, App>, cwd: Option<String>, profile: Option<String>) -> Result<String, Msg> {
    app.windows.open(&handle, wins::Request { cwd, profile, layout: None }).map_err(|e| msg!("error.window", detail = e))
}

#[tauri::command]
fn session_save(window: tauri::WebviewWindow, app: State<App>, layout: serde_json::Value) {
    app.session.save(window.label(), layout);
}

/// Quit, after the interface asked about running programs: every window's layout is kept.
#[tauri::command]
fn app_quit(handle: AppHandle, app: State<App>) {
    app.session.quitting();
    app.ptys.kill_all();
    handle.exit(0);
}

#[tauri::command]
fn settings_read(app: State<App>) -> Option<String> {
    app.settings.read()
}

/// Writes the settings and tells the other windows, which apply them too.
#[tauri::command]
fn settings_write(window: tauri::WebviewWindow, app: State<App>, text: String) -> Result<(), Msg> {
    app.settings.write(&text).map_err(|e| msg!("error.settingsWrite", detail = e))?;
    let from = window.label().to_string();
    let _ = window.app_handle().emit_filter("settings-synced", text, |t| match t {
        tauri::EventTarget::WebviewWindow { label } | tauri::EventTarget::Window { label } | tauri::EventTarget::Webview { label } => label != &from,
        _ => false,
    });
    Ok(())
}

#[tauri::command]
fn settings_open_file(app: State<App>) -> Result<(), Msg> {
    if app.settings.read().is_none() {
        app.settings.write("{}\n").map_err(|e| msg!("error.settingsWrite", detail = e))?;
    }
    system::open_in_editor(app.settings.path())
}

#[tauri::command]
fn open_url(url: String) -> Result<(), Msg> {
    system::open_url(&url)
}

#[tauri::command]
fn open_path(path: String) -> Result<(), Msg> {
    system::open_path(std::path::Path::new(&path))
}

/// macOS: opens System Settings at Privacy & Security, Full Disk Access (D52).
#[tauri::command]
fn open_privacy_settings() -> Result<(), Msg> {
    platform::open_privacy_settings().map_err(|e| msg!("error.open", detail = e))
}

#[tauri::command]
fn reveal_in_file_manager(path: String) -> Result<(), Msg> {
    system::reveal_in_file_manager(std::path::Path::new(&path))
}

// ----- Delete confirmation (D51) -----

/// While the self-test runs, a delete or trash may only name something strictly inside the self-test's own
/// sandbox folder (`selftest_fs.rs`, FG-018); with no sandbox yet it refuses everything. Never active otherwise.
fn confine_in_selftest(cwd: &str, target: &str, home: &std::path::Path, trashing: bool) -> Result<(), Msg> {
    if !selftest_enabled() {
        return Ok(());
    }
    let root = selftest_fs::root().ok_or_else(|| msg!("error.deleteUnsafe"))?;
    let path = delete::resolve(cwd, target, home)?;
    if !selftest_fs::inside(&path, root) {
        return Err(msg!("error.deleteUnsafe"));
    }
    if trashing && let Some(name) = path.file_name() {
        selftest_fs::record_trashed(&name.to_string_lossy());
    }
    Ok(())
}

/// What deleting one named folder or file in `cwd` would remove (bounded count, off the interface thread).
#[tauri::command]
async fn delete_plan(app: State<'_, App>, cwd: String, target: String) -> Result<delete::DeletePlan, Msg> {
    let home = app.home.clone();
    confine_in_selftest(&cwd, &target, &home, false)?;
    tauri::async_runtime::spawn_blocking(move || delete::plan(&cwd, &target, &home, delete::Limits::default(), cfg!(any(target_os = "macos", windows))))
        .await
        .map_err(|e| msg!("error.deleteFailed", detail = e))?
}

/// Moves the confirmed target to the Trash or Recycle Bin. KS Forge has no delete of its own.
#[tauri::command]
async fn delete_trash(app: State<'_, App>, cwd: String, target: String, kind: String) -> Result<(), Msg> {
    let home = app.home.clone();
    confine_in_selftest(&cwd, &target, &home, true)?;
    tauri::async_runtime::spawn_blocking(move || delete::trash_target(&cwd, &target, &kind, &home, platform::trash_item))
        .await
        .map_err(|e| msg!("error.deleteFailed", detail = e))?
}

// ----- Project Folder Tree, Search, Preview & Git -----

#[tauri::command]
async fn tree_find_root(cwd: String) -> String {
    tauri::async_runtime::spawn_blocking(move || fs_tree::find_project_root(&cwd)).await.unwrap_or_default()
}

#[tauri::command]
async fn tree_list_dir(path: String, show_hidden: bool, offset: usize, limit: usize) -> Result<fs_tree::DirPage, Msg> {
    tauri::async_runtime::spawn_blocking(move || fs_tree::list_dir(&path, show_hidden, offset, limit))
        .await
        .map_err(|e| msg!("error.treeRead", detail = e))?
}

#[tauri::command]
async fn tree_search_files(root: String, query: String, show_hidden: bool, respect_gitignore: bool, limit: usize) -> Vec<fs_search::SearchHit> {
    tauri::async_runtime::spawn_blocking(move || fs_search::search_files(&root, &query, show_hidden, respect_gitignore, limit))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn tree_search_stream(
    app: State<'_, App>,
    root: String,
    query: String,
    show_hidden: bool,
    respect_gitignore: bool,
    limit: usize,
    on_batch: Channel<fs_search::SearchBatch>,
) -> Result<(), Msg> {
    let gen_counter = Arc::clone(&app.search_gen);
    let my_gen = gen_counter.fetch_add(1, Ordering::Relaxed) + 1;
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let opts = fs_search::SearchOptions { root: &root, query: &query, show_hidden, respect_gitignore, limit };
        fs_search::search_files_stream(&opts, &gen_counter, my_gen, |batch| {
            let _ = on_batch.send(batch);
        });
    })
    .await;
    Ok(())
}

#[tauri::command]
fn tree_search_cancel(app: State<App>) {
    app.search_gen.fetch_add(1, Ordering::Relaxed);
}

#[tauri::command]
fn tree_watch_set(app: State<App>, root: Option<String>, dirs: Vec<String>) {
    let visible = root.as_deref().is_some_and(|r| !r.is_empty());
    app.sidebar_visible.store(visible, Ordering::Relaxed);
    app.tree_watcher.set_dirs(root, dirs);
    app.tree_watcher.set_paused(!visible || !app.focused.load(Ordering::Relaxed));
}

#[tauri::command]
async fn tree_read_preview(path: String) -> Result<fs_tree::FilePreview, Msg> {
    tauri::async_runtime::spawn_blocking(move || fs_tree::read_preview(&path))
        .await
        .map_err(|e| msg!("error.treeRead", detail = e))?
}

#[tauri::command]
fn tree_create_entry(parent: String, name: String, is_dir: bool) -> Result<String, Msg> {
    fs_tree::create_entry(&parent, &name, is_dir)
}

#[tauri::command]
fn tree_rename_entry(path: String, new_name: String) -> Result<String, Msg> {
    fs_tree::rename_entry(&path, &new_name)
}

#[tauri::command]
fn tree_delete_entry(path: String) -> Result<(), Msg> {
    fs_tree::delete_entry(&path)
}

#[tauri::command]
async fn tree_dir_fingerprints(paths: Vec<String>) -> Vec<(String, u64)> {
    tauri::async_runtime::spawn_blocking(move || fs_tree::dir_fingerprints(&paths)).await.unwrap_or_default()
}

#[tauri::command]
async fn paths_exist(base_dir: String, candidates: Vec<String>) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || fs_tree::paths_exist(&base_dir, &candidates)).await.unwrap_or_default()
}

#[tauri::command]
async fn git_status(path: String) -> git_status::GitSummary {
    tauri::async_runtime::spawn_blocking(move || git_status::status(&path)).await.unwrap_or_default()
}

#[tauri::command]
async fn git_refs(path: String) -> git_status::GitRefs {
    tauri::async_runtime::spawn_blocking(move || git_status::refs(&path)).await.unwrap_or_default()
}

// ----- Workflows, Project Recipes, Workspaces & SSH -----

#[tauri::command]
fn workflows_read(app: State<App>) -> Option<String> {
    app.workflows.read()
}

#[tauri::command]
fn workflows_write(window: tauri::WebviewWindow, app: State<App>, text: String) -> Result<(), Msg> {
    app.workflows.write(&text).map_err(|e| msg!("error.settingsWrite", detail = e))?;
    let from = window.label().to_string();
    let _ = window.app_handle().emit_filter("workflows-synced", text, |t| match t {
        tauri::EventTarget::WebviewWindow { label } | tauri::EventTarget::Window { label } | tauri::EventTarget::Webview { label } => label != &from,
        _ => false,
    });
    Ok(())
}

#[tauri::command]
fn workspaces_read(app: State<App>) -> Option<String> {
    app.workspaces.read()
}

#[tauri::command]
fn workspaces_write(app: State<App>, text: String) -> Result<(), Msg> {
    app.workspaces.write(&text).map_err(|e| msg!("error.settingsWrite", detail = e))
}

#[tauri::command]
async fn recipes_discover(path: String) -> recipes::ProjectRecipesResult {
    tauri::async_runtime::spawn_blocking(move || recipes::discover(&path))
        .await
        .unwrap_or(recipes::ProjectRecipesResult { root: String::new(), recipes: Vec::new(), project_workflows_json: None })
}

#[tauri::command]
async fn ssh_hosts(app: State<'_, App>) -> Result<Vec<String>, Msg> {
    let home = app.home.clone();
    Ok(tauri::async_runtime::spawn_blocking(move || recipes::ssh_hosts(&home)).await.unwrap_or_default())
}

// ----- Command History & Autocomplete -----

#[tauri::command]
fn history_record(app: State<App>, command: String, cwd: String, exit_code: i32, duration_ms: u64, shell: String, max_entries: usize) -> bool {
    app.history.record(&command, &cwd, exit_code, duration_ms, &shell, max_entries)
}

#[tauri::command]
fn history_query(app: State<App>, query: String, cwd: String, limit: usize, only_prefix: bool) -> Vec<history::RankedHistory> {
    app.history.query(&query, &cwd, limit, only_prefix)
}

#[tauri::command]
fn history_recent(app: State<App>, limit: usize) -> Vec<history::HistoryEntry> {
    app.history.recent(limit)
}

#[tauri::command]
fn history_clear(app: State<App>) {
    app.history.clear();
}

#[tauri::command]
async fn history_import_shells(app: State<'_, App>) -> Result<usize, Msg> {
    let history = Arc::clone(&app.history);
    let home = app.home.clone();
    Ok(tauri::async_runtime::spawn_blocking(move || history.import_shell_histories_if_empty(&home)).await.unwrap_or(0))
}

#[tauri::command]
async fn complete_paths(app: State<'_, App>, cwd: String, partial: String, dirs_only: bool, limit: usize) -> Result<Vec<complete::PathCandidate>, Msg> {
    let home = app.home.clone();
    Ok(tauri::async_runtime::spawn_blocking(move || complete::complete_paths(&cwd, &home, &partial, dirs_only, limit))
        .await
        .unwrap_or_default())
}

#[tauri::command]
async fn complete_commands() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| complete::path_commands().to_vec()).await.unwrap_or_default()
}

/// Saves exported terminal output to a local text file inside the user's chosen path.
#[tauri::command]
fn export_text_file(path: String, content: String) -> Result<(), Msg> {
    let p = std::path::Path::new(&path);
    if !p.is_absolute() {
        return Err(msg!("error.treeWrite", detail = "path must be absolute"));
    }
    ks_utility::atomic::write_atomic(p, content.as_bytes()).map_err(|e| msg!("error.treeWrite", detail = e))
}

#[tauri::command]
fn clipboard_read() -> Result<String, Msg> {
    system::clipboard_read()
}

#[tauri::command]
fn clipboard_write(text: String) -> Result<(), Msg> {
    system::clipboard_write(&text)
}

#[tauri::command]
fn update_due(app: State<App>) -> bool {
    app.updater.due()
}

#[tauri::command]
async fn update_check(app: State<'_, App>) -> Result<updates::Check, Msg> {
    app.updater.check().await
}

#[tauri::command]
async fn update_install(app: State<'_, App>, retry: bool) -> Result<&'static str, Msg> {
    app.updater.install(retry).await
}

/// The first window is up: an update that was just installed is good, so its swap script deletes
/// the previous app instead of putting it back (ks-utility specs/app-update.md, "Keeping the
/// previous app"). Nothing at any other start.
#[tauri::command]
fn startup_confirmed() {
    confirm::confirm_startup();
}

/// The self-test (KS_FORGE_SELFTEST=1, used on CI and in development): the interface drives
/// tabs, splits, a shell, themes and settings in the real window, then reports here.
#[tauri::command]
fn selftest_enabled() -> bool {
    std::env::var_os("KS_FORGE_SELFTEST").is_some()
}


/// Opens a tab for `request` in the window in front, or a new window when asked or when
/// there is none (Dock menu, Finder, a second launch on Windows).
fn open_request(app: &AppHandle, mut request: wins::Request, new_window: bool) {
    // A file's path (Explorer, Finder) opens its folder; a path that is not there, home.
    request.cwd = request.cwd.as_deref().and_then(|c| folder_of(std::path::Path::new(c)));
    if !new_window && let Some(w) = wins::front(app) {
        let _ = w.emit_to(w.label(), "open-request", &request);
        let _ = w.unminimize();
        let _ = w.set_focus();
        return;
    }
    if let Err(e) = app.state::<App>().windows.open(app, request) {
        eprintln!("could not open a window: {e}");
    }
}

/// The folder for a path from Finder or Explorer: the path itself, or a file's folder.
fn folder_of(path: &std::path::Path) -> Option<String> {
    let dir = if path.is_dir() { Some(path) } else { path.parent() };
    dir.filter(|d| d.is_dir()).map(|d| d.to_string_lossy().into_owned())
}

/// The menu bar's labels (the interface's language) and the user's shortcuts (macOS).
#[tauri::command]
#[allow(unused_variables)]
fn menu_update(handle: AppHandle, text: serde_json::Value, secure: bool) -> Result<(), Msg> {
    #[cfg(target_os = "macos")]
    {
        let text: std::collections::HashMap<String, platform::MenuText> = serde_json::from_value(text).unwrap_or_default();
        let menu = platform::build_menu(&handle, &text, secure).map_err(|e| msg!("error.menu", detail = e))?;
        handle.set_menu(menu).map_err(|e| msg!("error.menu", detail = e))?;
    }
    Ok(())
}

/// The profiles, for the Dock menu (macOS) and the taskbar jump list (Windows).
#[tauri::command]
#[allow(unused_variables)]
fn profiles_changed(profiles: Vec<(String, String)>, new_window: String, new_tab: String) {
    #[cfg(target_os = "macos")]
    platform::set_dock_profiles(profiles, new_window, new_tab);
    #[cfg(windows)]
    platform::update_jump_list(&profiles, &new_window);
}

/// Secure Keyboard Entry (macOS).
#[tauri::command]
#[allow(unused_variables)]
fn secure_input(on: bool) {
    #[cfg(target_os = "macos")]
    platform::set_secure_input(on);
}

/// The blur behind a translucent background (macOS: under-window material; Windows: acrylic).
#[tauri::command]
fn window_set_blur(window: tauri::WebviewWindow, on: bool) -> Result<(), Msg> {
    let effects = if on { Some(platform::blur_effects()) } else { None };
    window.set_effects(effects).map_err(|e| msg!("error.window", detail = e))
}

/// Opens a profile marked "Run as administrator" in an elevated copy of the app (Windows).
#[tauri::command]
#[allow(unused_variables)]
fn run_elevated(profile: String) -> bool {
    #[cfg(windows)]
    {
        platform::run_elevated(&profile)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Whether a screen reader runs (VoiceOver, Narrator, NVDA), for screen reader mode "auto".
#[tauri::command]
fn screen_reader_active() -> bool {
    platform::screen_reader_active()
}

/// Updates the custom maximize button rect for native Snap Layouts hit-testing (Windows 11).
#[tauri::command]
#[allow(unused_variables)]
fn window_max_button_rect(window: tauri::WebviewWindow, left: f64, top: f64, right: f64, bottom: f64) {
    #[cfg(windows)]
    platform::set_max_button_rect(&window, left, top, right, bottom);
}

/// For the self-test: this system's integrations are in place.
#[tauri::command]
fn selftest_platform() -> String {
    platform::self_check()
}

/// For the self-test: its sandbox folder and the random id in every name in it.
#[tauri::command]
fn selftest_sandbox() -> Result<(String, String), Msg> {
    selftest_fs::ensure()
}

/// For the self-test: makes folders (`dir`) and small files (`file`) inside the sandbox, by relative name.
#[tauri::command]
fn selftest_prepare(entries: Vec<(String, String)>) -> Result<(), Msg> {
    for (rel, kind) in entries {
        selftest_fs::make(&rel, &kind)?;
    }
    Ok(())
}

/// For the self-test: whether something is at this relative path in the sandbox.
#[tauri::command]
fn selftest_exists(rel: String) -> bool {
    selftest_fs::exists(&rel)
}

/// The self-test's progress, appended to its result file, so a hang shows how far it got.
#[tauri::command]
fn selftest_progress(step: String) {
    if !selftest_enabled() {
        return;
    }
    if let Some(path) = std::env::var_os("KS_FORGE_SELFTEST_OUT") {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(f, "progress: {step}");
        }
    }
}

/// Milliseconds since the process started, for the self-test's start-up measurement.
#[tauri::command]
fn app_uptime_ms() -> u64 {
    START.get().map_or(0, |t| t.elapsed().as_millis() as u64)
}

static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

#[tauri::command]
fn selftest_report(handle: AppHandle, ok: bool, report: String) {
    if !selftest_enabled() {
        return;
    }
    // Remove the sandbox and what Move to Trash left in the macOS Trash; a leftover fails the run (FG-018).
    handle.state::<App>().ptys.kill_all();
    let (clean, cleaned) = selftest_fs::cleanup();
    let ok = ok && clean;
    let report = if cleaned.is_empty() { report } else { format!("{report} | cleanup: {cleaned}") };
    let line = format!("KS_FORGE_SELFTEST {} {report}", if ok { "PASS" } else { "FAIL" });
    println!("{line}");
    // A Windows release build has no console, so the result also goes to a file if asked.
    if let Some(path) = std::env::var_os("KS_FORGE_SELFTEST_OUT") {
        let _ = std::fs::write(path, format!("{line}\n"));
    }
    let _ = std::fs::remove_dir_all(selftest_config_dir());
    handle.exit(if ok { 0 } else { 1 });
}


/// "Reopen windows and tabs" (`restoreSession` in settings.json), on unless set to false.
fn restore_enabled(settings_text: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(settings_text)
        .ok()
        .and_then(|v| v.get("restoreSession").and_then(serde_json::Value::as_bool))
        .unwrap_or(true)
}

/// At start: a folder or profile from the command line opens one window for it; otherwise
/// the windows of the last run come back (when on), or one new window.
fn open_first_windows(handle: &AppHandle, restore: bool) {
    let app = handle.state::<App>();
    let args: Vec<String> = std::env::args().collect();
    let mut requests = Vec::new();
    if let Some(r) = wins::request_from_args(&args) {
        requests.push(r);
    } else if restore && !selftest_enabled() {
        requests.extend(app.session.load().into_iter().map(|layout| wins::Request { layout: Some(layout), ..Default::default() }));
    }
    if requests.is_empty() {
        requests.push(wins::Request::default());
    }
    for r in requests {
        if let Err(e) = app.windows.open(handle, r) {
            eprintln!("could not open a window: {e}");
        }
    }
}

/// The self-test's own settings and data folder (removed with the result).
fn selftest_config_dir() -> PathBuf {
    std::env::temp_dir().join(format!("ks-forge-selftest-{}", std::process::id()))
}

pub fn run() {
    let _ = START.set(std::time::Instant::now());
    // Tells the swap script of a Mac update that the new version runs (`startup_confirmed`).
    confirm::on_start();
    // In the self-test a panic is its result: a Windows release build has no console.
    if selftest_enabled() {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            if let Some(path) = std::env::var_os("KS_FORGE_SELFTEST_OUT") {
                let _ = std::fs::write(path, format!("KS_FORGE_SELFTEST FAIL panic: {info}\n"));
            }
            previous(info);
        }));
    }
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();
    // Windows: a second launch (Explorer's "Open in KS Forge", the jump list, a shortcut)
    // opens a tab in the running app. An elevated copy stays on its own.
    #[cfg(windows)]
    if !platform::is_elevated_copy() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let new_window = wins::wants_new_window(&args);
            let request = wins::request_from_args(&args).unwrap_or_default();
            open_request(app, request, new_window);
        }));
    }
    builder
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let handle = app.handle().clone();
            // The self-test never touches the user's settings.
            let config_dir = if selftest_enabled() { selftest_config_dir() } else { app.path().app_config_dir()? };
            // Nor the user's session, history or updater files (FG-018): all of it in the temporary folder.
            let data_dir = if selftest_enabled() { config_dir.join("data") } else { app.path().app_data_dir()? };
            let home = app.path().home_dir()?;
            let integration_dir = data_dir.join("shell-integration");
            if let Err(e) = integration::install(&integration_dir) {
                eprintln!("could not write the shell integration scripts: {e}");
            }
            let version = app.package_info().version.to_string();
            let focused = Arc::new(AtomicBool::new(true));
            let settings = Arc::new(settings::SettingsFile::new(&config_dir, Arc::clone(&focused)));
            let watch_handle = handle.clone();
            settings.watch(move |text| {
                let _ = watch_handle.emit("settings-file-changed", text);
            });
            let workflows = Arc::new(watched_file::WatchedFile::new(config_dir.join("workflows.json"), Arc::clone(&focused)));
            let wf_handle = handle.clone();
            Arc::clone(&workflows).watch("workflows-watch", move |text| {
                let _ = wf_handle.emit("workflows-file-changed", text);
            });
            let workspaces = Arc::new(watched_file::WatchedFile::new(config_dir.join("workspaces.json"), Arc::clone(&focused)));
            let history = Arc::new(history::HistoryStore::new(&data_dir));
            let tree_handle = handle.clone();
            let tree_watcher = fs_watch::TreeWatcher::new(move |ev| {
                let _ = tree_handle.emit("tree-fs-changed", ev);
            });
            tree_watcher.set_paused(true);
            let restore = settings.read().as_deref().map(restore_enabled).unwrap_or(true);
            app.manage(App {
                ptys: Arc::new(pty::Ptys::default()),
                windows: wins::Windows::default(),
                session: session_store::SessionStore::new(&data_dir),
                settings,
                workflows,
                workspaces,
                history,
                tree_watcher,
                search_gen: Arc::new(AtomicU64::new(0)),
                focused,
                sidebar_visible: AtomicBool::new(false),
                updater: updates::Updater::new(version.clone(), &data_dir, is_dev(&handle)),
                home,
                integration_dir,
                version,
            });
            #[cfg(target_os = "macos")]
            {
                app.set_menu(platform::build_menu(&handle, &Default::default(), false)?)?;
                let dock_handle = handle.clone();
                platform::install(move |r| match r {
                    platform::Request::NewWindow => open_request(&dock_handle, wins::Request::default(), true),
                    platform::Request::NewTab { profile } => open_request(&dock_handle, wins::Request { profile, ..Default::default() }, false),
                    platform::Request::Folder { path, new_window } => {
                        if let Some(cwd) = folder_of(std::path::Path::new(&path)) {
                            open_request(&dock_handle, wins::Request { cwd: Some(cwd), ..Default::default() }, new_window);
                        }
                    }
                });
                app.on_menu_event(|app, event| {
                    // Menu commands act on the window in front.
                    if let Some(w) = wins::front(app) {
                        let _ = w.emit_to(w.label(), "menu-action", event.id().0.as_str());
                    } else if event.id().0 == "newWindow" {
                        let _ = app.state::<App>().windows.open(app, wins::Request::default());
                    }
                });
            }
            open_first_windows(&handle, restore);
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Focused(is_focused) => {
                let app = window.app_handle();
                let any_focused = *is_focused || app.webview_windows().values().any(|w| w.is_focused().unwrap_or(false));
                let state = app.state::<App>();
                state.focused.store(any_focused, Ordering::Relaxed);
                state.settings.set_focused(any_focused);
                state.workflows.set_focused(any_focused);
                let visible = state.sidebar_visible.load(Ordering::Relaxed);
                state.tree_watcher.set_paused(!any_focused || !visible);
            }
            tauri::WindowEvent::Destroyed => {
                let app = window.app_handle();
                let last = app.webview_windows().is_empty();
                app.state::<App>().session.closed(window.label(), last);
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            shells_detect,
            pty_spawn,
            pty_write,
            pty_resize,
            pty_kill,
            pty_busy,
            settings_read,
            settings_write,
            settings_open_file,
            open_url,
            open_path,
            reveal_in_file_manager,
            open_privacy_settings,
            delete_plan,
            delete_trash,
            tree_find_root,
            tree_list_dir,
            tree_search_files,
            tree_search_stream,
            tree_search_cancel,
            tree_watch_set,
            tree_read_preview,
            tree_create_entry,
            tree_rename_entry,
            tree_delete_entry,
            tree_dir_fingerprints,
            paths_exist,
            git_status,
            git_refs,
            workflows_read,
            workflows_write,
            workspaces_read,
            workspaces_write,
            recipes_discover,
            ssh_hosts,
            history_record,
            history_query,
            history_recent,
            history_clear,
            history_import_shells,
            complete_paths,
            complete_commands,
            export_text_file,
            clipboard_read,
            clipboard_write,
            update_due,
            update_check,
            update_install,
            startup_confirmed,
            pty_busy_any,
            pty_echo_enabled,
            window_request,
            window_new,
            session_save,
            app_quit,
            menu_update,
            profiles_changed,
            secure_input,
            window_set_blur,
            screen_reader_active,
            window_max_button_rect,
            selftest_platform,
            run_elevated,
            selftest_enabled,
            selftest_report,
            selftest_progress,
            selftest_sandbox,
            selftest_prepare,
            selftest_exists,
            app_uptime_ms,
        ])
        .build(tauri::generate_context!())
        .expect("error while building KS Forge")
        .run(|app, event| match event {
            tauri::RunEvent::Exit => app.state::<App>().ptys.kill_all(),
            // Folders opened with KS Forge in Finder, or dropped on its Dock icon.
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Opened { urls } => {
                for url in urls {
                    if let Ok(path) = url.to_file_path()
                        && let Some(cwd) = folder_of(&path)
                    {
                        open_request(app, wins::Request { cwd: Some(cwd), ..Default::default() }, false);
                    }
                }
            }
            _ => {}
        });
}
