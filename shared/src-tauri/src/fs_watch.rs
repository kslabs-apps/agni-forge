//! Event-driven, debounced (250 ms) OS filesystem watching via `notify` (FSEvents on macOS,
//! ReadDirectoryChangesW on Windows).
//!
//! Used for both:
//! 1. Config files (`settings.json`, `workflows.json`) — replacing unconditional 700 ms polling
//!    with 0% idle CPU event delivery.
//! 2. The Project Folder Tree — watching only the active project root, currently expanded
//!    directories (non-recursive), and `.git` metadata (`HEAD` / `index`). Automatically pauses
//!    when the sidebar is hidden or the window loses focus, flushing once when focus returns.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;

const DEBOUNCE: Duration = Duration::from_millis(250);
const MAX_WATCHED_DIRS: usize = 64;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeChangeEvent {
    pub dirs: Vec<String>,
    pub git_changed: bool,
}

enum FileCmd {
    Event(notify::Result<Event>),
    Focus(bool),
}

/// Handle returned by [`watch_file`] to notify the watcher when window focus changes.
pub struct FileWatchHandle {
    tx: mpsc::Sender<FileCmd>,
}

impl FileWatchHandle {
    pub fn set_focused(&self, focused: bool) {
        let _ = self.tx.send(FileCmd::Focus(focused));
    }
}

/// Watches a single config file by watching its parent directory non-recursively with `notify`,
/// debouncing bursts over 250 ms and deferring emission while no window is focused.
pub fn watch_file(
    path: PathBuf,
    thread_name: &str,
    focused: Arc<AtomicBool>,
    on_event: impl Fn() + Send + 'static,
) -> Option<FileWatchHandle> {
    let parent = path.parent()?.to_path_buf();
    let _ = std::fs::create_dir_all(&parent);
    let file_name = path.file_name()?.to_os_string();
    let (tx, rx) = mpsc::channel::<FileCmd>();
    let cb_tx = tx.clone();

    let mut watcher = RecommendedWatcher::new(
        move |res| {
            let _ = cb_tx.send(FileCmd::Event(res));
        },
        Config::default(),
    )
    .ok()?;
    watcher.watch(&parent, RecursiveMode::NonRecursive).ok()?;

    let _ = std::thread::Builder::new().name(thread_name.into()).spawn(move || {
        // Keep the OS watcher alive for the lifetime of this thread.
        let _watcher = watcher;
        let mut pending = false;
        let mut deferred = false;
        let mut deadline = Instant::now();

        loop {
            let msg = if pending {
                let wait = deadline.saturating_duration_since(Instant::now());
                match rx.recv_timeout(wait) {
                    Ok(m) => Some(m),
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        pending = false;
                        if focused.load(Ordering::Relaxed) {
                            deferred = false;
                            on_event();
                        } else {
                            deferred = true;
                        }
                        continue;
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
            } else {
                match rx.recv() {
                    Ok(m) => Some(m),
                    Err(_) => break,
                }
            };

            match msg {
                Some(FileCmd::Event(Ok(ev))) => {
                    let touches_target = ev.paths.is_empty()
                        || ev.paths.iter().any(|p| p.file_name().is_some_and(|n| n == file_name));
                    if touches_target {
                        pending = true;
                        deadline = Instant::now() + DEBOUNCE;
                    }
                }
                Some(FileCmd::Event(Err(_))) => {}
                Some(FileCmd::Focus(true)) => {
                    if deferred {
                        deferred = false;
                        pending = false;
                        on_event();
                    }
                }
                Some(FileCmd::Focus(false)) => {}
                None => break,
            }
        }
    });

    Some(FileWatchHandle { tx })
}

enum TreeCmd {
    SetDirs { root: Option<PathBuf>, dirs: Vec<PathBuf> },
    SetPaused(bool),
    Event(notify::Result<Event>),
    #[cfg(test)]
    Stop,
}

/// Manages non-recursive OS watches for the Project Folder Tree's root, expanded directories,
/// and `.git` metadata. Zero CPU when idle; pauses when sidebar is closed or window unfocused.
pub struct TreeWatcher {
    tx: mpsc::Sender<TreeCmd>,
}

impl TreeWatcher {
    pub fn new(on_change: impl Fn(TreeChangeEvent) + Send + 'static) -> Self {
        let (tx, rx) = mpsc::channel::<TreeCmd>();
        let cb_tx = tx.clone();

        let _ = std::thread::Builder::new().name("tree-watch".into()).spawn(move || {
            let mut watcher = RecommendedWatcher::new(
                move |res| {
                    let _ = cb_tx.send(TreeCmd::Event(res));
                },
                Config::default(),
            )
            .ok();

            let mut watched: HashSet<PathBuf> = HashSet::new();
            let mut git_dir: Option<PathBuf> = None;
            let mut paused = false;
            let mut dirty_dirs: HashSet<PathBuf> = HashSet::new();
            let mut dirty_git = false;
            let mut deadline: Option<Instant> = None;

            let flush = |dirs: &mut HashSet<PathBuf>, git: &mut bool| {
                if dirs.is_empty() && !*git {
                    return;
                }
                let out_dirs: Vec<String> = dirs.drain().map(|p| p.to_string_lossy().into_owned()).collect();
                let git_changed = std::mem::replace(git, false);
                on_change(TreeChangeEvent { dirs: out_dirs, git_changed });
            };

            loop {
                let msg = if let Some(dl) = deadline {
                    let wait = dl.saturating_duration_since(Instant::now());
                    match rx.recv_timeout(wait) {
                        Ok(m) => m,
                        Err(mpsc::RecvTimeoutError::Timeout) => {
                            deadline = None;
                            if !paused {
                                flush(&mut dirty_dirs, &mut dirty_git);
                            }
                            continue;
                        }
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                } else {
                    match rx.recv() {
                        Ok(m) => m,
                        Err(_) => break,
                    }
                };

                match msg {
                    TreeCmd::SetDirs { root, dirs } => {
                        let mut desired: HashSet<PathBuf> = HashSet::new();
                        let next_git = root.as_ref().and_then(|r| find_git_dir(r));
                        if let Some(r) = root
                            && r.is_dir()
                        {
                            desired.insert(r);
                        }
                        for d in dirs.into_iter().take(MAX_WATCHED_DIRS) {
                            if d.is_dir() {
                                desired.insert(d);
                            }
                        }
                        if let Some(ref g) = next_git {
                            desired.insert(g.clone());
                        }
                        git_dir = next_git;

                        if let Some(ref mut w) = watcher {
                            for old in watched.difference(&desired) {
                                let _ = w.unwatch(old);
                            }
                            for add in desired.difference(&watched) {
                                let _ = w.watch(add, RecursiveMode::NonRecursive);
                            }
                        }
                        watched = desired;
                        dirty_dirs.retain(|d| watched.contains(d));
                    }
                    TreeCmd::SetPaused(p) => {
                        let was_paused = paused;
                        paused = p;
                        if was_paused && !paused && (!dirty_dirs.is_empty() || dirty_git) {
                            deadline = None;
                            flush(&mut dirty_dirs, &mut dirty_git);
                        }
                    }
                    TreeCmd::Event(Ok(ev)) => {
                        let mut any = false;
                        for p in &ev.paths {
                            if let Some(ref g) = git_dir
                                && (p == g || p.starts_with(g))
                            {
                                dirty_git = true;
                                any = true;
                                continue;
                            }
                            // Attribute file/folder changes to the watched directory containing them.
                            if let Some(parent) = match_watched_dir(p, &watched) {
                                dirty_dirs.insert(parent);
                                dirty_git = true;
                                any = true;
                            }
                        }
                        if any {
                            deadline = Some(Instant::now() + DEBOUNCE);
                        }
                    }
                    TreeCmd::Event(Err(_)) => {}
                    #[cfg(test)]
                    TreeCmd::Stop => break,
                }
            }
        });

        Self { tx }
    }

    pub fn set_dirs(&self, root: Option<String>, dirs: Vec<String>) {
        let root_pb = root.filter(|s| !s.is_empty()).map(PathBuf::from);
        let dir_pbs = dirs.into_iter().filter(|s| !s.is_empty()).map(PathBuf::from).collect();
        let _ = self.tx.send(TreeCmd::SetDirs { root: root_pb, dirs: dir_pbs });
    }

    pub fn set_paused(&self, paused: bool) {
        let _ = self.tx.send(TreeCmd::SetPaused(paused));
    }

    #[cfg(test)]
    fn stop(&self) {
        let _ = self.tx.send(TreeCmd::Stop);
    }
}

fn find_git_dir(root: &Path) -> Option<PathBuf> {
    let mut cur = Some(root);
    for _ in 0..8 {
        let dir = cur?;
        let dot_git = dir.join(".git");
        if dot_git.is_dir() {
            return Some(dot_git);
        }
        cur = dir.parent();
    }
    None
}

fn match_watched_dir(event_path: &Path, watched: &HashSet<PathBuf>) -> Option<PathBuf> {
    if watched.contains(event_path) {
        return Some(event_path.to_path_buf());
    }
    if let Some(parent) = event_path.parent()
        && watched.contains(parent)
    {
        return Some(parent.to_path_buf());
    }
    // Canonical fallback (macOS /var vs /private/var symlinks on temp dirs).
    let canon = event_path.canonicalize().ok()?;
    for w in watched {
        if let Ok(cw) = w.canonicalize()
            && (canon == cw || canon.parent().is_some_and(|p| p == cw))
        {
            return Some(w.clone());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ksforge-fswatch-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d.canonicalize().unwrap_or(d)
    }

    #[test]
    fn tree_watcher_emits_debounced_dir_change() {
        let dir = temp_dir("emit");
        let (tx, rx) = mpsc::channel::<TreeChangeEvent>();
        let watcher = TreeWatcher::new(move |ev| {
            let _ = tx.send(ev);
        });
        watcher.set_dirs(Some(dir.to_string_lossy().into_owned()), vec![]);
        // Give the watcher thread a moment to register the OS watch.
        std::thread::sleep(Duration::from_millis(120));
        std::fs::write(dir.join("hello.txt"), "hi").unwrap();
        let ev = rx.recv_timeout(Duration::from_secs(3)).expect("expected debounced change event");
        assert!(ev.dirs.iter().any(|p| Path::new(p) == dir), "got: {ev:?}");
        watcher.stop();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tree_watcher_suppresses_events_while_paused_and_flushes_on_resume() {
        let dir = temp_dir("pause");
        let (tx, rx) = mpsc::channel::<TreeChangeEvent>();
        let watcher = TreeWatcher::new(move |ev| {
            let _ = tx.send(ev);
        });
        watcher.set_dirs(Some(dir.to_string_lossy().into_owned()), vec![]);
        std::thread::sleep(Duration::from_millis(120));
        watcher.set_paused(true);
        std::fs::write(dir.join("paused.txt"), "data").unwrap();
        // Must NOT emit while paused.
        assert!(rx.recv_timeout(Duration::from_millis(500)).is_err());
        // Resuming flushes the deferred change immediately.
        watcher.set_paused(false);
        let ev = rx.recv_timeout(Duration::from_secs(3)).expect("expected flushed change event on resume");
        assert!(ev.dirs.iter().any(|p| Path::new(p) == dir), "got: {ev:?}");
        watcher.stop();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
