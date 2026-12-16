//! The self-test's file sandbox (FG-018). The self-test drives real deletes in the real app, so every
//! rule that keeps it away from anything else lives here, in Rust, not in the script that runs it:
//!
//! - nothing in this module works unless the app was started in self-test mode (`KS_FORGE_SELFTEST`);
//! - the self-test gets ONE new folder under the system temp folder, with a random name; every fixture
//!   is made inside it, and `delete_plan` and `delete_trash` refuse any path whose canonical form is not
//!   strictly inside it (a symlink that leads out, `..`, the folder itself, a sibling with a longer
//!   name are all outside) while the self-test runs;
//! - at the end (`cleanup`, called with the result, a failure too) the folder is removed, and the one
//!   item each "Move to Trash" left in the macOS Trash (its name carries the folder's random id, so it
//!   is ours alone). On Windows the Recycle Bin keeps what was moved there: it cannot be emptied item by
//!   item without the shell's own undelete data, so it is left (named in specs/progress.md).

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use crate::msg;
use crate::msg::Msg;

struct Sandbox {
    root: PathBuf,
    id: String,
}

static SANDBOX: OnceLock<Sandbox> = OnceLock::new();
static TRASHED: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Every command here refuses unless the app runs its self-test.
fn require_enabled() -> Result<(), Msg> {
    if crate::selftest_enabled() { Ok(()) } else { Err(msg!("error.deleteUnsafe")) }
}

fn random_id() -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    h.write_u128(nanos);
    h.write_u32(std::process::id());
    format!("{:016x}", h.finish())
}

/// The sandbox folder while the self-test runs and has asked for it; never otherwise.
pub fn root() -> Option<&'static Path> {
    if crate::selftest_enabled() { SANDBOX.get().map(|s| s.root.as_path()) } else { None }
}

/// The path as a shell takes it (no `\\?\` prefix on Windows).
fn shell_form(p: &Path) -> String {
    let s = p.to_string_lossy().into_owned();
    s.strip_prefix(r"\\?\").filter(|r| r.as_bytes().get(1) == Some(&b':')).map(str::to_owned).unwrap_or(s)
}

/// Makes (once) the sandbox and returns its path and random id.
pub fn ensure() -> Result<(String, String), Msg> {
    require_enabled()?;
    if SANDBOX.get().is_none() {
        let id = random_id();
        let dir = std::env::temp_dir().join(format!("ksforge-selftest-{id}"));
        fs::create_dir(&dir).map_err(|e| msg!("error.deleteFailed", detail = e))?;
        let root = fs::canonicalize(&dir).map_err(|e| msg!("error.deleteFailed", detail = e))?;
        let _ = SANDBOX.set(Sandbox { root, id });
    }
    let s = SANDBOX.get().ok_or_else(|| msg!("error.deleteUnsafe"))?;
    Ok((shell_form(&s.root), s.id.clone()))
}

/// A relative path of plain names: no root, no `..`, no `.`.
fn plain_relative(rel: &str) -> Option<PathBuf> {
    let p = Path::new(rel);
    if rel.is_empty() || p.is_absolute() || !p.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    Some(p.to_path_buf())
}

/// Makes a folder (`dir`) or a small file (`file`) inside the sandbox.
pub fn make(rel: &str, kind: &str) -> Result<(), Msg> {
    require_enabled()?;
    let root = root().ok_or_else(|| msg!("error.deleteUnsafe"))?;
    let rel = plain_relative(rel).ok_or_else(|| msg!("error.deleteUnsafe"))?;
    let full = root.join(&rel);
    let dir = if kind == "dir" { full.clone() } else { full.parent().map(Path::to_path_buf).unwrap_or_else(|| full.clone()) };
    fs::create_dir_all(&dir).map_err(|e| msg!("error.deleteFailed", detail = e))?;
    if !inside(&dir, root) {
        return Err(msg!("error.deleteUnsafe"));
    }
    if kind == "file" {
        fs::write(&full, b"ksforge selftest\n").map_err(|e| msg!("error.deleteFailed", detail = e))?;
    }
    Ok(())
}

/// Whether something (a link too) is at this path inside the sandbox.
pub fn exists(rel: &str) -> bool {
    let (Some(root), Some(rel)) = (root(), plain_relative(rel)) else { return false };
    fs::symlink_metadata(root.join(rel)).is_ok()
}

/// Whether `path` is strictly inside `root` once every symlink is resolved. A final component that is a
/// link counts by where it leads, so a link out of the sandbox is outside. The root itself is not inside.
pub fn inside(path: &Path, root: &Path) -> bool {
    let Ok(root) = fs::canonicalize(root) else { return false };
    let resolved = match fs::symlink_metadata(path) {
        Ok(m) if m.file_type().is_symlink() => fs::canonicalize(path).ok(),
        _ => match (path.parent().map(fs::canonicalize), path.file_name()) {
            (Some(Ok(parent)), Some(name)) => Some(parent.join(name)),
            _ => None,
        },
    };
    resolved.is_some_and(|p| p != root && p.starts_with(&root))
}

/// Remembers the name of a folder "Move to Trash" took, so `cleanup` can take it out of the Trash again.
pub fn record_trashed(name: &str) {
    if let Ok(mut v) = TRASHED.lock() {
        v.push(name.to_owned());
    }
}

/// Removes the sandbox and our own items from the macOS Trash. Returns whether everything is gone, and a
/// short note for the result line. Safe to call twice.
pub fn cleanup() -> (bool, String) {
    if !crate::selftest_enabled() {
        return (true, String::new());
    }
    let Some(s) = SANDBOX.get() else { return (true, String::new()) };
    let mut clean = true;
    let temp = fs::canonicalize(std::env::temp_dir()).unwrap_or_default();
    let leaf_ok = s.root.file_name().and_then(|n| n.to_str()) == Some(&format!("ksforge-selftest-{}", s.id));
    if leaf_ok && s.root.parent() == Some(temp.as_path()) {
        let _ = fs::remove_dir_all(&s.root);
    }
    if s.root.exists() {
        clean = false;
    }
    let names = TRASHED.lock().map(|v| v.clone()).unwrap_or_default();
    #[allow(unused_mut)]
    let mut removed = 0usize;
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME") {
        let trash = PathBuf::from(home).join(".Trash");
        for name in &names {
            // Only a single plain name that carries this run's random id.
            if name.contains(&s.id) && plain_relative(name).is_some_and(|p| p.components().count() == 1) {
                let item = trash.join(name);
                if fs::symlink_metadata(&item).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink()) && fs::remove_dir_all(&item).is_ok() {
                    removed += 1;
                }
            }
        }
        if removed != names.len() {
            clean = false;
        }
    }
    let note = if cfg!(target_os = "macos") {
        format!("sandbox removed, {removed} of {} Trash items removed", names.len())
    } else {
        format!("sandbox removed, {} Recycle Bin items left (Windows)", names.len())
    };
    (clean, note)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ksforge-selftestfs-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        fs::canonicalize(&d).unwrap()
    }

    // issue: FG-018
    #[test]
    fn fg018_inside_means_strictly_inside_after_resolving_links() {
        let base = temp("inside");
        let root = base.join("sandbox");
        let outside = base.join("outside");
        let evil = base.join("sandbox-evil");
        for d in [&root, &outside, &evil, &root.join("ok dir")] {
            fs::create_dir_all(d).unwrap();
        }
        fs::create_dir_all(outside.join("victim")).unwrap();
        assert!(inside(&root.join("ok dir"), &root));
        assert!(!inside(&root, &root), "the sandbox itself is not inside it");
        assert!(!inside(&outside.join("victim"), &root));
        assert!(!inside(&evil, &root), "a longer sibling name is not inside");
        assert!(!inside(&root.join("..").join("outside"), &root));
        assert!(!inside(&root.join("missing").join("x"), &root), "a path that cannot be resolved is refused");
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(&outside, root.join("escape")).unwrap();
            symlink(outside.join("victim"), root.join("link-to-victim")).unwrap();
            symlink(root.join("ok dir"), root.join("link-in")).unwrap();
            assert!(!inside(&root.join("escape").join("victim"), &root), "a folder link that leads out");
            assert!(!inside(&root.join("escape"), &root), "the link itself, when it leads out");
            assert!(!inside(&root.join("link-to-victim"), &root));
            assert!(inside(&root.join("link-in"), &root), "a link that stays inside");
        }
        let _ = fs::remove_dir_all(&base);
    }

    // issue: FG-018
    #[test]
    fn fg018_fixture_names_must_be_plain_relative_names() {
        assert!(plain_relative("a/b c").is_some());
        for bad in ["", "/etc", "../x", "a/../b", "./a", "C:\\x"] {
            if cfg!(windows) || bad != "C:\\x" {
                assert!(plain_relative(bad).is_none(), "{bad}");
            }
        }
    }

    // issue: FG-018
    #[test]
    fn fg018_nothing_works_outside_self_test_mode() {
        // The unit tests do not run in self-test mode (no KS_FORGE_SELFTEST), so every entry point refuses.
        assert!(std::env::var_os("KS_FORGE_SELFTEST").is_none());
        assert!(ensure().is_err());
        assert!(make("a", "dir").is_err());
        assert!(root().is_none());
        assert!(!exists("a"));
    }
}
