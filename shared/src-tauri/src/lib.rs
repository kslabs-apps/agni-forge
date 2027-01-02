//! Agni Forge: the Tauri side. Terminal sessions (PTY / ConPTY), the shells found here, shell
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
mod ledger;
pub mod msg;
mod pty;
pub mod recipes;
#[cfg(feature = "ks-selftest")]
mod selftest;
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
    #[cfg(feature = "ks-selftest")]
    pub fn self_check() -> String {
        String::new()
    }
    pub fn reveal_in_file_manager(path: &std::path::Path) -> std::io::Result<()> {
        let dir = if path.is_dir() { path } else { path.parent().unwrap_or(path) };
        std::process::Command::new("xdg-open").arg(dir).spawn().map(|_| ())
    }
}

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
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
    ledger: Arc<ledger::Ledger>,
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
fn pty_spawn(handle: AppHandle, app: State<App>, #[allow(unused_mut)] mut spec: pty::SpawnSpec, output: Channel<InvokeResponseBody>) -> Result<pty::SpawnResult, Msg> {
    #[cfg(feature = "ks-selftest")]
    selftest::shell_env(&mut spec.env);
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
    app.ptys.write_bytes(id, data.into_bytes())
}

#[tauri::command]
fn pty_ack(app: State<App>, id: u32, bytes: usize) {
    app.ptys.ack(id, bytes);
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
    let label = window.label();
    let (request, queued) = app.windows.take_and_mark_ready(label);
    for r in queued {
        let _ = window.emit_to(label, "open-request", &r);
    }
    request
}

/// Async on purpose: a synchronous command runs on the main thread, and creating a window
/// there deadlocks on Windows (Tauri's documented limit).
#[tauri::command]
async fn window_new(handle: AppHandle, app: State<'_, App>, cwd: Option<String>, profile: Option<String>) -> Result<String, Msg> {
    app.windows.open(&handle, wins::Request { cwd, profile, cmd: None, layout: None }).map_err(|e| msg!("error.window", detail = e))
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
    ledger::save_watched_file(app.settings.watched(), &text, &app.ledger)?;
    app.ledger.set_enabled(ledger::fault_journal_enabled(&text));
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
        app.settings.write("{}\n").map_err(|e| {
            app.ledger.record_fault(ledger::io_error_event_code(&e), None);
            msg!("error.settingsWrite", detail = e)
        })?;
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

/// What deleting one named folder or file in `cwd` would remove (bounded count, off the interface thread).
#[tauri::command]
async fn delete_plan(app: State<'_, App>, cwd: String, target: String) -> Result<delete::DeletePlan, Msg> {
    let home = app.home.clone();
    #[cfg(feature = "ks-selftest")]
    selftest::confine(&delete::resolve(&cwd, &target, &home)?, false)?;
    tauri::async_runtime::spawn_blocking(move || delete::plan(&cwd, &target, &home, delete::Limits::default(), cfg!(any(target_os = "macos", windows))))
        .await
        .map_err(|e| msg!("error.deleteFailed", detail = e))?
}

/// Moves the confirmed target to the Trash or Recycle Bin. Agni Forge has no delete of its own.
#[tauri::command]
async fn delete_trash(app: State<'_, App>, cwd: String, target: String, kind: String) -> Result<(), Msg> {
    let home = app.home.clone();
    #[cfg(feature = "ks-selftest")]
    selftest::confine(&delete::resolve(&cwd, &target, &home)?, true)?;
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
    #[cfg(feature = "ks-selftest")]
    selftest::confine(&std::path::Path::new(&parent).join(&name), false)?;
    fs_tree::create_entry(&parent, &name, is_dir)
}

#[tauri::command]
fn tree_rename_entry(path: String, new_name: String) -> Result<String, Msg> {
    #[cfg(feature = "ks-selftest")]
    selftest::confine(std::path::Path::new(&path), false)?;
    fs_tree::rename_entry(&path, &new_name)
}

#[tauri::command]
fn tree_delete_entry(path: String) -> Result<(), Msg> {
    #[cfg(feature = "ks-selftest")]
    selftest::confine(std::path::Path::new(&path), false)?;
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
    ledger::save_watched_file(&app.workflows, &text, &app.ledger)?;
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
    ledger::save_watched_file(&app.workspaces, &text, &app.ledger)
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
fn export_text_file(app: State<App>, path: String, content: String) -> Result<(), Msg> {
    let p = std::path::Path::new(&path);
    if !p.is_absolute() {
        return Err(msg!("error.treeWrite", detail = "path must be absolute"));
    }
    ks_utility::atomic::write_atomic(p, content.as_bytes()).map_err(|e| {
        app.ledger.record_fault(ledger::io_error_event_code(&e), None);
        msg!("error.treeWrite", detail = e)
    })
}

// ----- Offline Issue Ledger (Spec 96 §2) -----

#[tauri::command]
fn ledger_status(app: State<App>) -> ledger::LedgerStatusDto {
    app.ledger.status()
}

#[tauri::command]
fn ledger_set_enabled(app: State<App>, enabled: bool) {
    app.ledger.set_enabled(enabled);
}

#[tauri::command]
fn ledger_add_note(app: State<App>, kind: String, screen_id: String, text: String) -> Result<ledger::LedgerNoteDto, Msg> {
    app.ledger.add_note(&kind, &screen_id, &text)
}

#[tauri::command]
fn ledger_list_notes(app: State<App>) -> Result<Vec<ledger::LedgerNoteDto>, Msg> {
    app.ledger.list_notes()
}

#[tauri::command]
fn clipboard_read() -> Result<String, Msg> {
    system::clipboard_read()
}

#[tauri::command]
fn clipboard_write(text: String) -> Result<(), Msg> {
    system::clipboard_write(&text)
}

/// The Updates section and the pop-up (updates.rs): what they show, also sent to every window as
/// `update-state` at each change.
#[tauri::command]
fn update_state(app: State<App>) -> updates::View {
    app.updater.view()
}

/// The window is drawn: the automatic check runs when it is switched on and due. True when this
/// window should open the update pop-up now.
#[tauri::command]
async fn update_opened(app: State<'_, App>) -> Result<bool, Msg> {
    Ok(app.updater.opened().await)
}

/// Something else is on the screen: the pop-up comes at the next start instead.
#[tauri::command]
fn update_later(app: State<App>) {
    app.updater.show_at_next_start();
}

#[tauri::command]
fn update_set_automatic(app: State<App>, on: bool) -> updates::View {
    app.updater.set_automatic(on)
}

#[tauri::command]
async fn update_check(app: State<'_, App>) -> Result<updates::View, Msg> {
    Ok(app.updater.check_now().await)
}

#[tauri::command]
async fn update_download(app: State<'_, App>) -> Result<bool, Msg> {
    Ok(app.updater.download().await)
}

/// The milliseconds after which the interface saves and quits; `null`: the app stays open.
#[tauri::command]
async fn update_install(app: State<'_, App>) -> Result<Option<u64>, Msg> {
    Ok(app.updater.install().await.map(|after| after.as_millis() as u64))
}

#[tauri::command]
fn update_keep_open(app: State<App>) -> updates::View {
    app.updater.keep_open()
}

#[tauri::command]
fn update_not_now(app: State<App>) -> updates::View {
    app.updater.not_now()
}

#[tauri::command]
fn update_open_notes(app: State<App>) -> Result<(), Msg> {
    app.updater.notes_url().map_or(Ok(()), |url| system::open_url(&url))
}

#[tauri::command]
fn update_dismiss_rolled_back(app: State<App>) -> updates::View {
    app.updater.dismiss_rolled_back()
}

/// The first window is up: an update that was just installed is good, so its swap script deletes
/// the previous app instead of putting it back (ks-utility specs/app-update.md, "Keeping the
/// previous app"). Nothing at any other start.
#[tauri::command]
fn startup_confirmed() {
    confirm::confirm_startup();
    #[cfg(feature = "ks-selftest")]
    selftest::startup_was_confirmed();
}

/// Requests received before `setup()` calls `app.manage(App)` (for example macOS `odoc`
/// AppleEvents delivered via `RunEvent::Opened` during cold launch).
static PENDING_OPEN: Mutex<Vec<(wins::Request, bool)>> = Mutex::new(Vec::new());

/// Opens a tab for `request` in the window in front, or a new window when asked or when
/// there is none (Dock menu, Finder, a second launch on Windows).
fn open_request(app: &AppHandle, mut request: wins::Request, new_window: bool) {
    // A file's path (Explorer, Finder) opens its folder; a path that is not there, home.
    request.cwd = request.cwd.as_deref().and_then(|c| wins::folder_of(std::path::Path::new(c)));
    let Some(state) = app.try_state::<App>() else {
        PENDING_OPEN.lock().unwrap_or_else(|e| e.into_inner()).push((request, new_window));
        return;
    };
    if !new_window && let Some(w) = wins::front(app) {
        if state.windows.deliver_or_queue(w.label(), &request) {
            let _ = w.emit_to(w.label(), "open-request", &request);
        }
        let _ = w.unminimize();
        let _ = w.set_focus();
        return;
    }
    if let Err(e) = state.windows.open(app, request) {
        eprintln!("could not open a window: {e}");
    }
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
    #[cfg(target_os = "macos")]
    let first = wins::request_from_args(&args).or_else(|| {
        let p = std::path::Path::new(args.get(1)?);
        wins::is_command_file(p)
            .then(|| wins::opened_request(p, true, platform::has_quarantine(p)))
            .flatten()
    });
    #[cfg(not(target_os = "macos"))]
    let first = wins::request_from_args(&args);
    if let Some(r) = first {
        requests.push(r);
    } else if restore {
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

pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(feature = "ks-selftest")]
    selftest::start(&context.config().identifier, &context.package_info().version.to_string());
    // Tells the swap script of a Mac update that the new version runs (`startup_confirmed`).
    confirm::on_start();
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();
    // Windows: a second launch (Explorer's "Open in Agni Forge", the jump list, a shortcut)
    // opens a tab in the running app. An elevated copy stays on its own.
    #[cfg(windows)]
    if !platform::is_elevated_copy() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let new_window = wins::wants_new_window(&args);
            let request = wins::request_from_args(&args).unwrap_or_default();
            open_request(app, request, new_window);
        }));
    }
    // The self-test's window never takes the focus (D55).
    #[cfg(all(feature = "ks-selftest", target_os = "macos"))]
    if selftest::active() {
        builder = builder.activate_ignoring_other_apps(false);
    }
    #[allow(unused_mut)]
    let mut app = builder
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let handle = app.handle().clone();
            // It has launched without coming to the front; from here on it may show windows.
            #[cfg(all(feature = "ks-selftest", target_os = "macos"))]
            if selftest::active() {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }
            #[allow(unused_mut)]
            let (mut config_dir, mut data_dir, mut home) = (app.path().app_config_dir()?, app.path().app_data_dir()?, app.path().home_dir()?);
            // The self-test never touches the person's settings, session, history or home folder (FG-018).
            #[cfg(feature = "ks-selftest")]
            if let (Some(c), Some(h)) = (selftest::config_dir(), selftest::home_dir()) {
                (data_dir, config_dir, home) = (c.join("data"), c, h);
            }
            let integration_dir = data_dir.join("shell-integration");
            let integration_err = integration::install(&integration_dir).err();
            if let Some(ref e) = integration_err {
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
            let initial_settings = settings.read();
            let restore = initial_settings.as_deref().map(restore_enabled).unwrap_or(true);
            let fault_journal_on = initial_settings.as_deref().map(ledger::fault_journal_enabled).unwrap_or(true);
            let ledger = Arc::new(ledger::Ledger::new(&data_dir, version.clone(), fault_journal_on));
            if let Some(ref e) = integration_err {
                ledger.record_fault(ledger::io_error_event_code(e), None);
            }
            let ptys = Arc::new(pty::Ptys::default());
            ptys.set_ledger(Arc::clone(&ledger));
            let windows = handle.clone();
            let updater = updates::Updater::new(
                version.clone(),
                is_dev(&handle),
                &data_dir,
                Box::new(move |v| drop(windows.emit("update-state", v))),
            );
            app.manage(App {
                ptys,
                windows: wins::Windows::default(),
                session: session_store::SessionStore::new(&data_dir),
                settings,
                workflows,
                workspaces,
                history,
                ledger,
                tree_watcher,
                search_gen: Arc::new(AtomicU64::new(0)),
                focused,
                sidebar_visible: AtomicBool::new(false),
                updater,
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
                        if let Some(cwd) = wins::folder_of(std::path::Path::new(&path)) {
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
            let pending = std::mem::take(&mut *PENDING_OPEN.lock().unwrap_or_else(|e| e.into_inner()));
            for (req, new_window) in pending {
                open_request(&handle, req, new_window);
            }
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
                let state = app.state::<App>();
                state.windows.closed(window.label());
                state.session.closed(window.label(), last);
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            shells_detect,
            pty_spawn,
            pty_write,
            pty_ack,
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
            ledger_status,
            ledger_set_enabled,
            ledger_add_note,
            ledger_list_notes,
            clipboard_read,
            clipboard_write,
            update_state,
            update_opened,
            update_later,
            update_set_automatic,
            update_check,
            update_download,
            update_install,
            update_keep_open,
            update_not_now,
            update_open_notes,
            update_dismiss_rolled_back,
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
            run_elevated,
            #[cfg(feature = "ks-selftest")]
            selftest::selftest_begin,
            #[cfg(feature = "ks-selftest")]
            selftest::selftest_uptime,
            #[cfg(feature = "ks-selftest")]
            selftest::selftest_progress,
            #[cfg(feature = "ks-selftest")]
            selftest::selftest_step,
            #[cfg(feature = "ks-selftest")]
            selftest::selftest_note,
            #[cfg(feature = "ks-selftest")]
            selftest::selftest_finish,
            #[cfg(feature = "ks-selftest")]
            selftest::selftest_prepare,
            #[cfg(feature = "ks-selftest")]
            selftest::selftest_exists,
            #[cfg(feature = "ks-selftest")]
            selftest::selftest_platform,
            #[cfg(feature = "ks-selftest")]
            selftest::selftest_startup_confirmed,
            #[cfg(feature = "ks-selftest")]
            selftest::selftest_resize,
        ])
        .build(context)
        .expect("error while building Agni Forge");
    #[cfg(all(feature = "ks-selftest", target_os = "macos"))]
    if selftest::active() {
        app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
        selftest::stay_behind();
    }
    app.run(|app, event| match event {
        tauri::RunEvent::Exit => app.state::<App>().ptys.kill_all(),
        // Folders or `.command` files opened with Agni Forge in Finder, or dropped on its Dock icon.
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Opened { urls } => {
            for url in urls {
                if let Ok(path) = url.to_file_path() {
                    let is_cmd = wins::is_command_file(&path);
                    let quarantined = is_cmd && platform::has_quarantine(&path);
                    if let Some(req) = wins::opened_request(&path, is_cmd, quarantined) {
                        open_request(app, req, false);
                    }
                }
            }
        }
        _ => {}
    });
}
