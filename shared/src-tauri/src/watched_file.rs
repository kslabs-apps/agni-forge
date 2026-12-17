//! Atomic local JSON files with OS event-driven, focus-aware external-edit watching.
//!
//! Shared by `settings.json`, `workflows.json` and `workspaces.json`. Our own writes are
//! tracked so they are never echoed back as outside edits, and watching uses `notify`
//! (via `fs_watch`) so idle CPU stays at 0% (KS-Suite performance budgets).

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use crate::fs_watch::{self, FileWatchHandle};

pub struct WatchedFile {
    path: PathBuf,
    /// What the file held at our last read or write. Held while the file itself is read or written, or the watcher
    /// could take a write of our own for an outside edit and bring an older setting back (FG-036).
    last: Mutex<Option<String>>,
    focused: Arc<AtomicBool>,
    handle: Mutex<Option<FileWatchHandle>>,
}

impl WatchedFile {
    pub fn new(path: PathBuf, focused: Arc<AtomicBool>) -> Self {
        Self { path, last: Mutex::new(None), focused, handle: Mutex::new(None) }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<String>> {
        self.last.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Reads the file's text, or None when it does not exist yet.
    pub fn read(&self) -> Option<String> {
        let mut last = self.lock();
        let text = std::fs::read_to_string(&self.path).ok()?;
        *last = Some(text.clone());
        Some(text)
    }

    /// Atomically writes `text`, creating parent directories as needed.
    pub fn write(&self, text: &str) -> std::io::Result<()> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let mut last = self.lock();
        ks_utility::atomic::write_atomic(&self.path, text.as_bytes())?;
        *last = Some(text.to_string());
        Ok(())
    }

    /// Returns the new text when the file changed on disk since our last read or write.
    pub fn changed(&self) -> Option<String> {
        let mut last = self.lock();
        let text = std::fs::read_to_string(&self.path).ok()?;
        if last.as_deref() == Some(text.as_str()) {
            return None;
        }
        *last = Some(text.clone());
        Some(text)
    }

    /// Starts event-driven `notify` watching (debounced 250 ms, deferred while unfocused).
    pub fn watch(self: Arc<Self>, thread_name: &str, on_change: impl Fn(String) + Send + 'static) {
        let this = Arc::clone(&self);
        let handle = fs_watch::watch_file(self.path.clone(), thread_name, Arc::clone(&self.focused), move || {
            if let Some(text) = this.changed() {
                on_change(text);
            }
        });
        if let Ok(mut slot) = self.handle.lock() {
            *slot = handle;
        }
    }

    /// Wakes the file watcher when window focus returns so deferred edits apply immediately.
    pub fn set_focused(&self, focused: bool) {
        if let Ok(slot) = self.handle.lock()
            && let Some(ref h) = *slot
        {
            h.set_focused(focused);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn own_writes_are_not_reported_and_outside_writes_are() {
        let dir = std::env::temp_dir().join(format!("ksforge-watched-{}", std::process::id()));
        let f = WatchedFile::new(dir.join("test.json"), Arc::new(AtomicBool::new(true)));
        assert_eq!(f.read(), None);
        f.write("{\"a\":1}").unwrap();
        assert_eq!(f.changed(), None);
        std::fs::write(f.path(), "{\"a\":2}").unwrap();
        assert_eq!(f.changed().as_deref(), Some("{\"a\":2}"));
        assert_eq!(f.changed(), None);
        assert_eq!(f.read().as_deref(), Some("{\"a\":2}"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    // issue: FG-036
    #[test]
    fn fg036_a_write_during_the_watchers_look_is_never_reported_as_an_outside_edit() {
        let dir = std::env::temp_dir().join(format!("ksforge-watched-race-{}", std::process::id()));
        let f = Arc::new(WatchedFile::new(dir.join("test.json"), Arc::new(AtomicBool::new(true))));
        f.write("0").unwrap();
        let done = Arc::new(AtomicBool::new(false));
        let (g, stop) = (Arc::clone(&f), Arc::clone(&done));
        let watcher = std::thread::spawn(move || {
            let mut reported = Vec::new();
            while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                reported.extend(g.changed());
            }
            reported
        });
        for n in 1..=400 {
            f.write(&n.to_string()).unwrap();
        }
        done.store(true, std::sync::atomic::Ordering::Relaxed);
        assert_eq!(watcher.join().unwrap(), Vec::<String>::new());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
