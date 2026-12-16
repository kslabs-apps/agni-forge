//! Fast filesystem path completion and `$PATH` executable cache for Intelligent Autocomplete.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::Serialize;

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PathCandidate {
    pub label: String,
    pub insert: String,
    pub kind: &'static str,
}

static PATH_COMMANDS: OnceLock<Vec<String>> = OnceLock::new();

/// Lists executable names found on `$PATH` (cached once per app process).
pub fn path_commands() -> &'static [String] {
    PATH_COMMANDS.get_or_init(|| {
        let mut names = BTreeSet::new();
        let path_env = std::env::var_os("PATH").unwrap_or_default();
        for dir in std::env::split_paths(&path_env) {
            let Ok(rd) = fs::read_dir(dir) else { continue };
            for entry in rd.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.starts_with('.') || name.is_empty() {
                    continue;
                }
                let Ok(meta) = fs::metadata(entry.path()) else { continue };
                if !meta.is_file() {
                    continue;
                }
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    if (meta.permissions().mode() & 0o111) == 0 {
                        continue;
                    }
                }
                #[cfg(windows)]
                {
                    let lower = name.to_ascii_lowercase();
                    if !(lower.ends_with(".exe") || lower.ends_with(".cmd") || lower.ends_with(".bat") || lower.ends_with(".ps1")) {
                        continue;
                    }
                }
                let clean = name.strip_suffix(".exe").unwrap_or(&name).to_string();
                names.insert(clean);
                if names.len() >= 2500 {
                    return names.into_iter().collect();
                }
            }
        }
        names.into_iter().collect()
    })
}

/// Completes filesystem paths starting from `partial` relative to `cwd` (expanding `~`).
pub fn complete_paths(cwd: &str, home: &Path, partial: &str, dirs_only: bool, limit: usize) -> Vec<PathCandidate> {
    let sep = if cfg!(windows) && partial.contains('\\') { '\\' } else { '/' };
    let (expanded_dir, prefix_display, needle) = split_path_prefix(cwd, home, partial, sep);
    let Ok(rd) = fs::read_dir(&expanded_dir) else { return Vec::new() };
    let needle_lower = needle.to_ascii_lowercase();
    let want_hidden = needle.starts_with('.');
    let cap = limit.clamp(1, 200);
    let mut matches: Vec<(i32, PathCandidate)> = Vec::new();

    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !want_hidden && name.starts_with('.') {
            continue;
        }
        let Ok(meta) = fs::metadata(entry.path()) else { continue };
        let is_dir = meta.is_dir();
        if dirs_only && !is_dir {
            continue;
        }
        let name_lower = name.to_ascii_lowercase();
        let score = if needle_lower.is_empty() {
            if is_dir { 20 } else { 10 }
        } else if name_lower.starts_with(&needle_lower) {
            100 + if name.starts_with(needle) { 10 } else { 0 } + if is_dir { 5 } else { 0 }
        } else if name_lower.contains(&needle_lower) {
            40 + if is_dir { 5 } else { 0 }
        } else {
            continue;
        };
        let suffix = if is_dir { sep.to_string() } else { String::new() };
        let insert = format!("{prefix_display}{name}{suffix}");
        matches.push((
            score,
            PathCandidate {
                label: format!("{name}{suffix}"),
                insert,
                kind: if is_dir { "dir" } else { "file" },
            },
        ));
    }
    matches.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.label.to_ascii_lowercase().cmp(&b.1.label.to_ascii_lowercase())));
    matches.truncate(cap);
    matches.into_iter().map(|(_, c)| c).collect()
}

fn split_path_prefix<'a>(cwd: &str, home: &Path, partial: &'a str, sep: char) -> (PathBuf, String, &'a str) {
    let last_sep = partial.rfind(['/', '\\']);
    match last_sep {
        Some(idx) => {
            let dir_part = &partial[..=idx];
            let needle = &partial[idx + 1..];
            let expanded = if dir_part == "~/" || dir_part == "~\\" {
                home.to_path_buf()
            } else if let Some(rest) = dir_part.strip_prefix("~/").or_else(|| dir_part.strip_prefix("~\\")) {
                home.join(rest)
            } else {
                let p = Path::new(dir_part);
                if p.is_absolute() { p.to_path_buf() } else { Path::new(cwd).join(p) }
            };
            (expanded, dir_part.to_string(), needle)
        }
        None => {
            if partial == "~" {
                (home.to_path_buf(), format!("~{sep}"), "")
            } else {
                (PathBuf::from(cwd), String::new(), partial)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn completes_directories_and_files_with_prefix_ranking() {
        let d = std::env::temp_dir().join(format!("ksforge-complete-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join("src")).unwrap();
        fs::create_dir_all(d.join("scripts")).unwrap();
        fs::write(d.join("setup.sh"), "").unwrap();

        let all = complete_paths(d.to_str().unwrap(), &d, "s", false, 20);
        assert_eq!(all.len(), 3);
        let dirs = complete_paths(d.to_str().unwrap(), &d, "s", true, 20);
        assert_eq!(dirs.len(), 2);
        assert!(dirs.iter().all(|c| c.kind == "dir" && c.insert.ends_with('/')));
        let _ = fs::remove_dir_all(&d);
    }

    // issue: FG-009
    #[test]
    fn fg009_names_with_spaces_complete_by_prefix_and_substring_and_stay_raw() {
        let d = std::env::temp_dir().join(format!("ksforge-complete-space-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join("KS Project")).unwrap();
        fs::write(d.join("My Notes.txt"), "").unwrap();

        let by_prefix = complete_paths(d.to_str().unwrap(), &d, "KS", true, 20);
        assert_eq!(by_prefix.len(), 1);
        assert_eq!(by_prefix[0].insert, "KS Project/");
        assert_eq!(by_prefix[0].label, "KS Project/");
        // The quote or backslash the user typed is removed by the interface before the lookup.
        let partial_with_space = complete_paths(d.to_str().unwrap(), &d, "ks pro", true, 20);
        assert_eq!(partial_with_space[0].insert, "KS Project/");
        let file = complete_paths(d.to_str().unwrap(), &d, "My N", false, 20);
        assert_eq!(file[0].insert, "My Notes.txt");
        let nested = complete_paths(d.to_str().unwrap(), &d, "KS Project/", false, 20);
        assert!(nested.is_empty());
        let _ = fs::remove_dir_all(&d);
    }
}
