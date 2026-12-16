//! The delete confirmation's Rust side (D51): resolving the one target, counting what is inside
//! (bounded, never through a symlink) and moving it to the Trash or Recycle Bin. Agni Forge has no
//! permanent delete of its own: "Delete permanently" lets the shell run the person's command.
//!
//! Safety rules, kept here so one place holds them:
//! - the target is one literal name (the interface refuses variables, globs, several targets and the
//!   like before it asks); the path is joined to the folder the shell is in and nothing else is guessed;
//! - the last path component is never followed if it is a symlink (the link itself is the target);
//! - the user's home folder, its parents, a drive or file system root and the folders directly under a
//!   root are never deleted, whatever the confirmation says;
//! - "Move to Trash" calls the system's own facility (`platform::trash_item`); if that fails the
//!   error is returned. Nothing in this module removes a file or folder in any other way;
//! - counting stops at `MAX_ENTRIES` entries or `MAX_MILLIS` milliseconds and then says it was cut short.

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::msg;
use crate::msg::Msg;

/// Entries counted at most before the count is reported as "at least".
pub const MAX_ENTRIES: usize = 20_000;
/// Time spent counting at most.
pub const MAX_MILLIS: u64 = 1_500;
/// File names shown in the confirmation.
pub const FIRST_FILES: usize = 5;

/// How the confirmation's target was found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    pub max_entries: usize,
    pub max_time: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self { max_entries: MAX_ENTRIES, max_time: Duration::from_millis(MAX_MILLIS) }
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeletePlan {
    /// The absolute path that would be deleted.
    pub path: String,
    pub name: String,
    /// `dir`, `file` or `symlink` (a link is deleted, never what it points to).
    pub kind: &'static str,
    pub files: usize,
    pub folders: usize,
    /// True when counting stopped at a limit: the numbers are "at least".
    pub truncated: bool,
    /// The first few files, relative to the target, shallowest first.
    pub first_files: Vec<String>,
    /// Whether this system can move it to the Trash (never a permanent delete in disguise).
    pub can_trash: bool,
}

/// Moves one path to the Trash or Recycle Bin. A function, so tests can stand in for the system.
pub type TrashFn = fn(&Path) -> Result<(), Msg>;

/// A target the interface may pass: one literal name, nothing a shell would expand.
fn literal_target(target: &str) -> bool {
    !target.is_empty()
        && target.len() < 4096
        && !target.starts_with('~')
        && !target.chars().any(|c| c.is_control() || matches!(c, '*' | '?' | '[' | ']' | '{' | '}' | '$' | '`' | '%' | '|' | '&' | ';' | '<' | '>' | '(' | ')' | '"'))
}

/// Joins `target` to `cwd` and removes `.` and `..` by name only (no file system access).
fn lexical_join(cwd: &Path, target: &str) -> PathBuf {
    let t = Path::new(target);
    let joined = if t.is_absolute() { t.to_path_buf() } else { cwd.join(t) };
    let mut out = PathBuf::new();
    for c in joined.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Whether `path` is one Agni Forge never deletes: a root, the folders directly under a root, the
/// user's home folder and everything above it.
pub fn is_protected(path: &Path, home: &Path) -> bool {
    let normal = path.components().filter(|c| matches!(c, Component::Normal(_))).count();
    if normal <= 1 {
        return true;
    }
    path == home || home.starts_with(path)
}

/// The path as the confirmation shows it: `canonicalize` gives `\\?\C:\...` on Windows, which nobody types (FG-022).
fn shown_path(path: &str, windows: bool) -> String {
    if windows { crate::fs_tree::normalize_fs_path(path) } else { path.to_owned() }
}

/// The one path a target names, or why it cannot be named with certainty.
pub fn resolve(cwd: &str, target: &str, home: &Path) -> Result<PathBuf, Msg> {
    if cwd.is_empty() || !Path::new(cwd).is_absolute() || !literal_target(target) {
        return Err(msg!("error.deleteUnsafe"));
    }
    let lexical = lexical_join(Path::new(cwd), target);
    let Some(name) = lexical.file_name().map(|n| n.to_owned()) else { return Err(msg!("error.deleteProtected")) };
    let Some(parent) = lexical.parent() else { return Err(msg!("error.deleteProtected")) };
    // The folders above the target may be symlinks; the target itself is never followed.
    let parent = fs::canonicalize(parent).map_err(|_| msg!("error.deleteNotFound", name = name.to_string_lossy()))?;
    let full = parent.join(&name);
    let meta = fs::symlink_metadata(&full).map_err(|_| msg!("error.deleteNotFound", name = name.to_string_lossy()))?;
    // `link/` would make the shell act on what the link points to.
    if meta.file_type().is_symlink() && target.ends_with(['/', '\\']) {
        return Err(msg!("error.deleteUnsafe"));
    }
    let home = fs::canonicalize(home).unwrap_or_else(|_| home.to_path_buf());
    if is_protected(&full, &home) {
        return Err(msg!("error.deleteProtected"));
    }
    Ok(full)
}

fn kind_of(meta: &fs::Metadata) -> &'static str {
    let t = meta.file_type();
    if t.is_symlink() {
        "symlink"
    } else if t.is_dir() {
        "dir"
    } else {
        "file"
    }
}

/// Counts what is inside `root`, breadth first, within `limits`. Symlinks count as files and are never entered.
pub fn count(root: &Path, limits: Limits) -> (usize, usize, bool, Vec<String>) {
    let start = Instant::now();
    let (mut files, mut folders, mut seen) = (0usize, 0usize, 0usize);
    let mut first: Vec<String> = Vec::new();
    let mut queue = std::collections::VecDeque::from([PathBuf::new()]);
    while let Some(rel) = queue.pop_front() {
        let Ok(rd) = fs::read_dir(root.join(&rel)) else { continue };
        let mut entries: Vec<(String, bool)> = Vec::new();
        for e in rd.flatten() {
            seen += 1;
            if seen > limits.max_entries || start.elapsed() >= limits.max_time {
                return (files, folders, true, first);
            }
            let is_dir = e.file_type().map(|t| t.is_dir() && !t.is_symlink()).unwrap_or(false);
            entries.push((e.file_name().to_string_lossy().into_owned(), is_dir));
        }
        entries.sort_by_key(|a| a.0.to_lowercase());
        for (name, is_dir) in entries {
            if is_dir {
                folders += 1;
                queue.push_back(rel.join(&name));
            } else {
                files += 1;
                if first.len() < FIRST_FILES {
                    first.push(rel.join(&name).to_string_lossy().into_owned());
                }
            }
        }
    }
    (files, folders, false, first)
}

/// What deleting `target` (a name in `cwd`) would remove. Runs off the interface thread (`lib.rs`).
pub fn plan(cwd: &str, target: &str, home: &Path, limits: Limits, can_trash: bool) -> Result<DeletePlan, Msg> {
    let path = resolve(cwd, target, home)?;
    let meta = fs::symlink_metadata(&path).map_err(|_| msg!("error.deleteNotFound", name = target))?;
    let kind = kind_of(&meta);
    let (files, folders, truncated, first_files) = if kind == "dir" { count(&path, limits) } else { (1, 0, false, Vec::new()) };
    Ok(DeletePlan {
        name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        path: shown_path(&path.to_string_lossy(), cfg!(windows)),
        kind,
        files,
        folders,
        truncated,
        first_files: if kind == "dir" { first_files } else { Vec::new() },
        can_trash,
    })
}

/// Moves what `plan` described to the Trash, after checking it is still the same kind of thing. It goes
/// only through `trash`; if that fails the error is returned and nothing else is tried.
pub fn trash_target(cwd: &str, target: &str, expect_kind: &str, home: &Path, trash: TrashFn) -> Result<(), Msg> {
    let path = resolve(cwd, target, home)?;
    let meta = fs::symlink_metadata(&path).map_err(|_| msg!("error.deleteNotFound", name = target))?;
    if kind_of(&meta) != expect_kind {
        return Err(msg!("error.deleteChanged", name = target));
    }
    trash(&path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    // issue: FG-022
    #[test]
    fn fg022_the_confirmation_shows_a_path_without_windows_raw_prefix() {
        assert_eq!(shown_path(r"\\?\C:\Users\me\KS Project", true), r"C:\Users\me\KS Project");
        assert_eq!(shown_path(r"\\?\UNC\wsl.localhost\Ubuntu\home\me\old", true), r"\\wsl.localhost\Ubuntu\home\me\old");
        assert_eq!(shown_path("/Users/me/KS Project", false), "/Users/me/KS Project");
    }

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ksforge-delete-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        fs::canonicalize(&d).unwrap()
    }

    fn fake_home(base: &Path) -> PathBuf {
        let h = base.join("home");
        fs::create_dir_all(&h).unwrap();
        h
    }

    static TRASHED: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());
    fn fake_trash(p: &Path) -> Result<(), Msg> {
        TRASHED.lock().unwrap().push(p.to_path_buf());
        fs::remove_dir_all(p).or_else(|_| fs::remove_file(p)).map_err(|e| msg!("error.trashFailed", detail = e))
    }
    fn failing_trash(_: &Path) -> Result<(), Msg> {
        Err(msg!("error.trashFailed", detail = "no trash"))
    }

    // issue: FG-012
    #[test]
    fn fg012_plan_counts_files_and_folders_and_lists_the_first_files() {
        let base = temp("plan");
        let home = fake_home(&base);
        let d = base.join("KS Project");
        fs::create_dir_all(d.join("a/b")).unwrap();
        fs::write(d.join("z.txt"), "").unwrap();
        fs::write(d.join("a/one.txt"), "").unwrap();
        fs::write(d.join("a/b/deep.txt"), "").unwrap();
        let p = plan(base.to_str().unwrap(), "KS Project", &home, Limits::default(), true).unwrap();
        assert_eq!((p.kind, p.files, p.folders, p.truncated), ("dir", 3, 2, false));
        assert_eq!(p.name, "KS Project");
        // Shallowest first.
        assert_eq!(p.first_files[0], "z.txt");
        assert_eq!(p.first_files.len(), 3);
        let _ = fs::remove_dir_all(&base);
    }

    // issue: FG-012
    #[test]
    fn fg012_counting_is_bounded_by_entries_and_by_time() {
        let base = temp("bound");
        let home = fake_home(&base);
        let d = base.join("big");
        fs::create_dir_all(&d).unwrap();
        for i in 0..50 {
            fs::write(d.join(format!("f{i}.txt")), "").unwrap();
        }
        let by_entries = plan(base.to_str().unwrap(), "big", &home, Limits { max_entries: 10, max_time: Duration::from_secs(5) }, true).unwrap();
        assert!(by_entries.truncated);
        assert!(by_entries.files <= 10);
        let by_time = plan(base.to_str().unwrap(), "big", &home, Limits { max_entries: 1000, max_time: Duration::ZERO }, true).unwrap();
        assert!(by_time.truncated);
        let _ = fs::remove_dir_all(&base);
    }

    // issue: FG-012
    #[cfg(unix)]
    #[test]
    fn fg012_counting_never_follows_a_symlink_and_a_link_target_is_the_link() {
        use std::os::unix::fs::symlink;
        let base = temp("link");
        let home = fake_home(&base);
        let outside = base.join("outside");
        fs::create_dir_all(&outside).unwrap();
        for i in 0..7 {
            fs::write(outside.join(format!("o{i}")), "").unwrap();
        }
        let d = base.join("proj");
        fs::create_dir_all(&d).unwrap();
        symlink(&outside, d.join("to-outside")).unwrap();
        symlink(&d, d.join("loop")).unwrap();
        fs::write(d.join("x"), "").unwrap();
        let p = plan(base.to_str().unwrap(), "proj", &home, Limits::default(), true).unwrap();
        assert_eq!((p.files, p.folders), (3, 0), "two links and one file, nothing entered");
        let l = plan(base.to_str().unwrap(), "proj/to-outside", &home, Limits::default(), true).unwrap();
        assert_eq!((l.kind, l.files), ("symlink", 1));
        // `link/` would make the shell act on the folder behind the link: refused.
        assert!(resolve(base.to_str().unwrap(), "proj/to-outside/", &home).is_err());
        // Trashing the link takes the link only, never what it points to.
        trash_target(base.to_str().unwrap(), "proj/to-outside", "symlink", &home, fake_trash).unwrap();
        assert!(!d.join("to-outside").exists() && fs::read_dir(&outside).unwrap().count() == 7);
        let _ = fs::remove_dir_all(&base);
    }

    // issue: FG-012
    #[test]
    fn fg012_unresolvable_or_protected_targets_are_refused() {
        let base = temp("refuse");
        let home = fake_home(&base);
        let cwd = base.to_str().unwrap();
        fs::create_dir_all(base.join("keep")).unwrap();
        for bad in ["", "$HOME", "*", "a*", "~", "~/x", "a b; rm -rf x", "`pwd`", "%USERPROFILE%", "keep|x", "a\nb"] {
            assert!(resolve(cwd, bad, &home).is_err(), "{bad:?} must not resolve");
        }
        assert!(resolve("", "keep", &home).is_err());
        assert!(resolve("relative/dir", "keep", &home).is_err());
        assert!(resolve(cwd, "missing", &home).is_err());
        // The folder the shell is in, its parents and the home folder are protected.
        assert!(resolve(cwd, "home", &home).is_err());
        assert!(resolve(cwd, "..", &home).is_err());
        assert!(resolve(&home.to_string_lossy(), ".", &home).is_err());
        assert!(is_protected(Path::new("/"), Path::new("/Users/me")));
        assert!(is_protected(Path::new("/Users"), Path::new("/Users/me")));
        assert!(is_protected(Path::new("/Users/me"), Path::new("/Users/me")));
        assert!(is_protected(Path::new("/Applications"), Path::new("/Users/me")));
        assert!(!is_protected(Path::new("/Users/me/Downloads/x"), Path::new("/Users/me")));
        assert!(resolve(cwd, "keep", &home).is_ok());
        let _ = fs::remove_dir_all(&base);
    }

    // issue: FG-012
    #[test]
    fn fg012_trash_goes_through_the_injected_function_and_never_falls_back_to_delete() {
        let base = temp("trash");
        let home = fake_home(&base);
        let d = base.join("KS Project");
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("a.txt"), "x").unwrap();
        let cwd = base.to_str().unwrap();
        // A failing Trash leaves everything where it was.
        let err = trash_target(cwd, "KS Project", "dir", &home, failing_trash).unwrap_err();
        assert_eq!(err.code, "error.trashFailed");
        assert!(d.join("a.txt").exists());
        // A working one is called once with the resolved path.
        trash_target(cwd, "KS Project", "dir", &home, fake_trash).unwrap();
        assert_eq!(TRASHED.lock().unwrap().iter().filter(|p| **p == d).count(), 1);
        assert!(!d.exists());
        let _ = fs::remove_dir_all(&base);
    }

    // issue: FG-012
    #[test]
    fn fg012_trash_checks_the_kind_and_refuses_protected_paths() {
        let base = temp("kind");
        let home = fake_home(&base);
        let cwd = base.to_str().unwrap();
        fs::create_dir_all(base.join("gone/inner")).unwrap();
        fs::write(base.join("gone/inner/f"), "").unwrap();
        // The target turned into something else since the confirmation was shown.
        assert_eq!(trash_target(cwd, "gone", "file", &home, fake_trash).unwrap_err().code, "error.deleteChanged");
        assert!(base.join("gone/inner/f").exists() && !TRASHED.lock().unwrap().contains(&base.join("gone")));
        // The home folder and everything above it are never trashed, even when asked by name.
        assert_eq!(trash_target(cwd, "home", "dir", &home, fake_trash).unwrap_err().code, "error.deleteProtected");
        assert_eq!(trash_target(&home.to_string_lossy(), "..", "dir", &home, fake_trash).unwrap_err().code, "error.deleteProtected");
        assert!(home.exists() && !TRASHED.lock().unwrap().iter().any(|p| p == &home || p == &base));
        // Already gone: an error, not a silent success.
        assert!(trash_target(cwd, "missing", "dir", &home, fake_trash).is_err());
        let _ = fs::remove_dir_all(&base);
    }
}
