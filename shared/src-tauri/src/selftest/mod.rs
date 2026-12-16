//! The built-in self-test's Rust side (specs/self-test.md; suite contract: ks-utility
//! `specs/self-test.md`). Compiled only with the Cargo feature `ks-selftest`, which production builds
//! never turn on, and then active only in a DEV build (identifier `….dev`) started with
//! `KS_SELFTEST=1` (older name: `KS_FORGE_SELFTEST`). The interface drives the real window
//! (`shared/src/lib/selftest.ts`); everything that keeps the run away from the person's own things
//! lives here:
//!
//! - settings, session and history are in a sandbox of their own, filled with what version 0.5.0 wrote
//!   (`v0.5.0/`, the upgrade check), and the shells get an empty home folder in it, so a run neither
//!   reads nor writes the person's shell history and startup files;
//! - deletes and the folder tree's changes are refused outside a second sandbox (FG-018);
//! - both sandboxes, and what "Move to Trash" put in the macOS Trash, are removed before the result is
//!   written; a leftover fails the run. On Windows the Recycle Bin keeps its items: it cannot be
//!   emptied item by item;
//! - on macOS the window stays behind every other window and never takes the focus.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use ks_utility::selftest::{Config, Report, Sandbox, progress, shell_form};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::msg;
use crate::msg::Msg;

#[cfg(target_os = "macos")]
#[path = "../../../../desktop/mac/src/selftest.rs"]
mod quiet;

const APP: &str = "ks-forge";
/// The older name of `KS_SELFTEST`, still read.
const ALIAS: &str = "KS_FORGE_SELFTEST";

#[cfg(not(windows))]
const OLD: (&str, &str) = (include_str!("v0.5.0/macos/settings.json"), include_str!("v0.5.0/macos/session.json"));
#[cfg(windows)]
const OLD: (&str, &str) = (include_str!("v0.5.0/windows/settings.json"), include_str!("v0.5.0/windows/session.json"));

/// Where this run keeps its files. Set once, when the self-test starts.
struct Places {
    /// Every fixture that is deleted is made in here, and nothing outside it can be deleted.
    files: PathBuf,
    /// The random part of that folder's name; it is in the name of everything moved to the Trash.
    id: String,
    /// `settings.json` and the like, with `data/` below it.
    config: PathBuf,
    /// The home folder of the app and its shells.
    home: PathBuf,
}

struct Run {
    config: Config,
    report: Report,
    files: Sandbox,
    own: Sandbox,
    trashed: Vec<String>,
    /// The step that runs, named when the time is up or the app panics.
    current: String,
}

static PLACES: OnceLock<Places> = OnceLock::new();
static RUN: Mutex<Option<Run>> = Mutex::new(None);
static STARTED: OnceLock<Instant> = OnceLock::new();
static TAKEN: AtomicBool = AtomicBool::new(false);
static CONFIRMED: AtomicBool = AtomicBool::new(false);

/// Whether this process runs the self-test.
pub fn active() -> bool {
    PLACES.get().is_some()
}

pub fn config_dir() -> Option<PathBuf> {
    PLACES.get().map(|p| p.config.clone())
}

pub fn home_dir() -> Option<PathBuf> {
    PLACES.get().map(|p| p.home.clone())
}

/// Called first in `run()`. A production identifier never tests itself, whatever the environment says.
pub fn start(identifier: &str, version: &str) {
    let _ = STARTED.set(Instant::now());
    if !identifier.ends_with(".dev") {
        return;
    }
    let Some(config) = Config::from_env(Some(ALIAS)) else { return };
    let out = config.out.clone();
    let timeout = config.timeout;
    match prepare(config, version) {
        Ok((places, run)) => {
            *lock() = Some(run);
            let _ = PLACES.set(places);
        }
        Err(e) => {
            if let Ok(mut report) = Report::new(APP, version) {
                let _ = report.fail("start", &format!("no sandbox: {e}"));
                let _ = report.publish(out.as_deref());
            }
            std::process::exit(1);
        }
    }
    #[cfg(target_os = "macos")]
    {
        quiet::keep_running();
        // The person at this Mac keeps the focus, or the run ends here.
        std::thread::spawn(|| {
            loop {
                if quiet::is_active() {
                    give_up("the app took the focus");
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        });
    }
    // A panic is the result too: a Windows release build has no console.
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        previous(info);
        give_up(&format!("panic: {info}"));
    }));
    std::thread::spawn(move || {
        std::thread::sleep(timeout);
        give_up(&format!("not finished after {} s", timeout.as_secs_f64()));
    });
}

/// Before the event loop starts: see `desktop/mac/src/selftest.rs`.
#[cfg(target_os = "macos")]
pub fn stay_behind() {
    quiet::stay_behind();
}

fn lock() -> std::sync::MutexGuard<'static, Option<Run>> {
    RUN.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn prepare(config: Config, version: &str) -> Result<(Places, Run), Box<dyn std::error::Error>> {
    let report = Report::new(APP, version)?;
    let (files, own) = (Sandbox::new(APP)?, Sandbox::new(APP)?);
    let home = PathBuf::from(shell_form(&own.resolve("home")?));
    write_old_version(&own, &shell_form(&home))?;
    // With a startup file of its own zsh does not offer to make one.
    own.write("home/.zshrc", b"")?;
    let places = Places {
        files: files.root().to_path_buf(),
        id: files.root_shell().rsplit('-').next().unwrap_or_default().to_owned(),
        config: PathBuf::from(shell_form(&own.resolve("config")?)),
        home,
    };
    Ok((places, Run { config, report, files, own, trashed: Vec::new(), current: "start".into() }))
}

/// The settings and the session that 0.5.0 wrote, with the folders they name, for the upgrade check.
fn write_old_version(own: &Sandbox, home: &str) -> Result<(), Box<dyn std::error::Error>> {
    for dir in ["home/My Project/src", "home/Notes"] {
        own.create_dir_all(dir)?;
    }
    own.write("home/My Project/README.md", b"ksforge selftest\n")?;
    for (rel, text) in [("config/settings.json", OLD.0), ("config/data/session.json", OLD.1)] {
        let mut v: Value = serde_json::from_str(text)?;
        fill_home(&mut v, home);
        own.write(rel, serde_json::to_string_pretty(&v)?.as_bytes())?;
    }
    Ok(())
}

/// Replaces `{home}` in every text of `v`.
fn fill_home(v: &mut Value, home: &str) {
    match v {
        Value::String(s) => *s = s.replace("{home}", home),
        Value::Array(a) => a.iter_mut().for_each(|x| fill_home(x, home)),
        Value::Object(o) => o.values_mut().for_each(|x| fill_home(x, home)),
        _ => {}
    }
}

/// The variables the shells get on top of their profile's: the sandbox's home folder, so nothing typed
/// by a run ends up in the person's shell history. (PowerShell finds its history without `HOME`.)
pub fn shell_env(env: &mut HashMap<String, String>) {
    if cfg!(unix)
        && let Some(p) = PLACES.get()
    {
        env.insert("HOME".into(), p.home.to_string_lossy().into_owned());
    }
}

/// While the self-test runs, only something strictly inside its files sandbox may be changed, with every
/// symlink resolved (FG-018). `trashing` remembers the name, so the run can take it out of the Trash.
pub fn confine(path: &Path, trashing: bool) -> Result<(), Msg> {
    if !active() {
        return Ok(());
    }
    let mut run = lock();
    let run = run.as_mut().filter(|r| r.files.contains(path)).ok_or_else(|| msg!("error.deleteUnsafe"))?;
    if trashing && let Some(name) = path.file_name() {
        run.trashed.push(name.to_string_lossy().into_owned());
    }
    Ok(())
}

/// `startup_confirmed` was called by the real window.
pub fn startup_was_confirmed() {
    CONFIRMED.store(true, Ordering::SeqCst);
}

/// A window of the self-test: on macOS never in front, never with the focus, and with nothing kept.
pub fn window_builder<'a, M: Manager<tauri::Wry>>(b: tauri::WebviewWindowBuilder<'a, tauri::Wry, M>) -> tauri::WebviewWindowBuilder<'a, tauri::Wry, M> {
    #[cfg(target_os = "macos")]
    let b = if active() { quiet::window_builder(b) } else { b };
    b
}

pub fn window_made(_win: &tauri::WebviewWindow) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    if active() {
        quiet::order_back(_win)?;
    }
    Ok(())
}

/// The macOS Trash items of this run: a plain folder, right in the Trash, whose name ends in this run's id.
#[cfg(target_os = "macos")]
fn empty_trash(names: &[String], id: &str) -> Result<(), String> {
    let trash = PathBuf::from(std::env::var_os("HOME").ok_or("no HOME")?).join(".Trash");
    for name in names {
        let item = trash.join(name);
        let ours = name.ends_with(id) && Path::new(name).file_name() == Some(OsStr::new(name));
        if !ours || !std::fs::symlink_metadata(&item).is_ok_and(|m| m.is_dir()) {
            return Err(format!("{name} is not in the Trash"));
        }
        std::fs::remove_dir_all(&item).map_err(|e| format!("{name} left in the Trash: {e}"))?;
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn empty_trash(_names: &[String], _id: &str) -> Result<(), String> {
    Ok(())
}

/// Cleans up and writes the one result line; only the first caller does. Returns whether it is a PASS.
fn finish(failure: Option<(&str, &str)>) -> Option<bool> {
    let mut run = lock().take()?;
    if let Some((id, reason)) = failure {
        let _ = run.report.fail(id, reason);
    }
    let id = PLACES.get().map(|p| p.id.as_str()).unwrap_or_default();
    let cleaned = [empty_trash(&run.trashed, id), run.files.close().map_err(|e| e.to_string()), run.own.close().map_err(|e| e.to_string())];
    let problems: Vec<String> = cleaned.into_iter().filter_map(Result::err).collect();
    let _ = if problems.is_empty() { run.report.step("cleanup") } else { run.report.fail("cleanup", &problems.join("; ")) };
    if let Err(e) = run.report.publish(run.config.out.as_deref()) {
        eprintln!("self-test: no result written: {e}");
        return Some(false);
    }
    Some(run.report.passed())
}

/// The end of a run that cannot go on (the time is up, a panic).
fn give_up(reason: &str) {
    // Never wait here: the thread that panicked may hold the lock.
    let current = match RUN.try_lock() {
        Ok(r) => r.as_ref().map(|r| r.current.clone()),
        Err(_) => return,
    };
    if let Some(step) = current
        && finish(Some((&step, reason))).is_some()
    {
        std::process::exit(1);
    }
}

// ----- Commands of the interface's part -----

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Begin {
    /// The sandbox folder for deletes, as a shell takes it, and the id in every name in it.
    files: String,
    id: String,
    home: String,
}

/// The first window that asks drives the self-test; null for every other one, and without a self-test.
#[tauri::command]
pub fn selftest_begin() -> Option<Begin> {
    let p = PLACES.get()?;
    if TAKEN.swap(true, Ordering::SeqCst) {
        return None;
    }
    Some(Begin { files: shell_form(&p.files), id: p.id.clone(), home: p.home.to_string_lossy().into_owned() })
}

#[tauri::command]
pub fn selftest_uptime() -> u64 {
    STARTED.get().map_or(0, |t| t.elapsed().as_millis() as u64)
}

/// A step starts: the heartbeat the runner shows when the app hangs.
#[tauri::command]
pub fn selftest_progress(step: String) {
    progress(&step);
    if let Some(run) = lock().as_mut() {
        run.current = step;
    }
}

/// A step passed.
#[tauri::command]
pub fn selftest_step(step: String) -> Result<(), String> {
    lock().as_mut().map_or(Ok(()), |run| run.report.step(&step).map_err(|e| e.to_string()))
}

/// A measurement or a fact for the log (stderr); the result line only holds step ids.
#[tauri::command]
pub fn selftest_note(text: String) {
    eprintln!("self-test: {text}");
}

/// The end: everything the app holds in the sandboxes is let go, they are removed, the line is written.
#[tauri::command]
pub async fn selftest_finish(handle: AppHandle, failed: Option<(String, String)>) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let app = handle.state::<crate::App>();
        app.session.quitting();
        app.ptys.kill_all();
        let end = Instant::now() + Duration::from_secs(5);
        while !app.ptys.ids().is_empty() && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(50));
        }
        if let Some(passed) = finish(failed.as_ref().map(|(a, b)| (a.as_str(), b.as_str()))) {
            handle.exit(i32::from(!passed));
        }
    })
    .await;
}

/// Makes folders (`dir`) and small files (`file`) in the files sandbox, by relative name.
#[tauri::command]
pub fn selftest_prepare(entries: Vec<(String, String)>) -> Result<(), String> {
    let run = lock();
    let files = &run.as_ref().ok_or("no self-test")?.files;
    for (rel, kind) in entries {
        if kind == "dir" { files.create_dir_all(&rel) } else { files.write(&rel, b"ksforge selftest\n") }.map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Whether something is at this relative path in the files sandbox.
#[tauri::command]
pub fn selftest_exists(rel: String) -> bool {
    lock().as_ref().is_some_and(|run| run.files.exists(&rel))
}

/// This system's integrations are in place.
#[tauri::command]
pub fn selftest_platform() -> String {
    crate::platform::self_check()
}

/// Whether the window confirmed the start (what an update that was just installed waits for).
#[tauri::command]
pub fn selftest_startup_confirmed() -> bool {
    CONFIRMED.load(Ordering::SeqCst)
}

/// Resizes the window (logical pixels), as a person dragging its edge does.
#[tauri::command]
pub fn selftest_resize(window: tauri::WebviewWindow, width: f64, height: f64) -> Result<(), String> {
    window.set_size(tauri::LogicalSize::new(width, height)).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    // issue: FG-018
    #[test]
    fn fg018_nothing_works_outside_self_test_mode() {
        // The unit tests never start the self-test, whatever the environment says.
        start("com.ks.forge", "0.0.0");
        assert!(!active());
        assert!(selftest_begin().is_none());
        assert!(selftest_prepare(vec![("a".into(), "dir".into())]).is_err());
        assert!(!selftest_exists("a".into()));
        assert_eq!(confine(Path::new("/anything"), false), Ok(()), "a normal run is not confined");
        assert!(finish(None).is_none(), "no result without a run");
    }

    #[test]
    fn the_old_version_files_name_folders_that_exist() {
        let own = Sandbox::new(APP).unwrap();
        let home = shell_form(&own.resolve("home").unwrap());
        write_old_version(&own, &home).unwrap();
        let read = |rel: &str| -> Value { serde_json::from_str(&std::fs::read_to_string(own.resolve(rel).unwrap()).unwrap()).unwrap() };
        let session = read("config/data/session.json");
        let panes = session[0]["panes"].as_object().unwrap();
        assert_eq!(panes.len(), 3);
        for p in panes.values() {
            assert!(Path::new(p["cwd"].as_str().unwrap()).is_dir(), "{p}");
        }
        assert!(!read("config/settings.json").to_string().contains("{home}"));
        own.close().unwrap();
    }
}
