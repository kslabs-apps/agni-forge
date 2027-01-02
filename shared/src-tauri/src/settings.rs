//! The settings file (specs/plan.md, 3): one `settings.json` in the app's config folder.
//! The interface owns its shape and defaults; here it is read, written atomically and
//! watched, so an edit in another editor applies at once.

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use crate::watched_file::WatchedFile;

pub const FILE_NAME: &str = "settings.json";

pub struct SettingsFile {
    file: Arc<WatchedFile>,
}

impl SettingsFile {
    pub fn new(dir: &Path, focused: Arc<AtomicBool>) -> Self {
        Self { file: Arc::new(WatchedFile::new(dir.join(FILE_NAME), focused)) }
    }

    pub fn path(&self) -> &Path {
        self.file.path()
    }

    pub fn watched(&self) -> &WatchedFile {
        &self.file
    }

    pub fn read(&self) -> Option<String> {
        self.file.read()
    }

    pub fn write(&self, text: &str) -> std::io::Result<()> {
        self.file.write(text)
    }

    pub fn watch(&self, on_change: impl Fn(String) + Send + 'static) {
        Arc::clone(&self.file).watch("settings-watch", on_change);
    }

    pub fn set_focused(&self, focused: bool) {
        self.file.set_focused(focused);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn own_writes_are_not_edits_and_outside_writes_are() {
        let dir = std::env::temp_dir().join(format!("ksforge-settings-{}", std::process::id()));
        let f = SettingsFile::new(&dir, Arc::new(AtomicBool::new(true)));
        assert_eq!(f.read(), None);
        f.write("{\"a\":1}").unwrap();
        assert_eq!(f.file.changed(), None);
        std::fs::write(f.path(), "{\"a\":2}").unwrap();
        assert_eq!(f.file.changed().as_deref(), Some("{\"a\":2}"));
        assert_eq!(f.file.changed(), None);
        assert_eq!(f.read().as_deref(), Some("{\"a\":2}"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
