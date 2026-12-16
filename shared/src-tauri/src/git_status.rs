//! Git status and reference inspector powered by the system `git` CLI.
//! Keeps binary size tiny (no bundled libgit2) while honoring user gitconfigs, worktrees,
//! submodules and fsmonitor.

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;

const GIT_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitSummary {
    pub is_repo: bool,
    pub root: String,
    pub branch: String,
    pub upstream: String,
    pub ahead: u32,
    pub behind: u32,
    /// Relative path (forward-slash normalized) -> compact badge ("M", "A", "D", "R", "U", "!")
    pub files: HashMap<String, String>,
    /// Ancestor folder relative path -> highest-priority badge among its descendants.
    pub dirs: HashMap<String, String>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRefs {
    pub branches: Vec<String>,
    pub tags: Vec<String>,
    pub remotes: Vec<String>,
    pub changed_files: Vec<String>,
}

fn git_cmd(cwd: &Path, args: &[&str]) -> Option<Vec<u8>> {
    let mut cmd = Command::new("git");
    cmd.args(args)
        .current_dir(cwd)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    // Drain stdout on a short-lived thread so large status outputs never deadlock on the pipe buffer.
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });
    let deadline = Instant::now() + GIT_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let bytes = reader.join().ok()?;
                return status.success().then_some(bytes);
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = reader.join();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = reader.join();
                return None;
            }
        }
    }
}

pub fn status(dir_path: &str) -> GitSummary {
    let norm = crate::fs_tree::normalize_fs_path(dir_path);
    let path = Path::new(&norm);
    if norm.is_empty() || crate::fs_tree::is_unc_server_only(&norm) || !path.is_dir() {
        return GitSummary::default();
    }
    let Some(root_bytes) = git_cmd(path, &["rev-parse", "--show-toplevel"]) else {
        return GitSummary::default();
    };
    let root = String::from_utf8_lossy(&root_bytes).trim().to_string();
    if root.is_empty() {
        return GitSummary::default();
    }
    let Some(raw) = git_cmd(Path::new(&root), &["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=normal"]) else {
        return GitSummary { is_repo: true, root, ..Default::default() };
    };
    let mut summary = parse_porcelain_v2(&raw);
    summary.is_repo = true;
    summary.root = root;
    summary
}

/// Parses `git status --porcelain=v2 -z --branch` NUL-delimited output.
pub fn parse_porcelain_v2(raw: &[u8]) -> GitSummary {
    let mut out = GitSummary { is_repo: true, ..Default::default() };
    let records: Vec<&[u8]> = raw.split(|&b| b == 0).collect();
    let mut i = 0usize;
    while i < records.len() {
        let rec = records[i];
        i += 1;
        if rec.is_empty() {
            continue;
        }
        let line = String::from_utf8_lossy(rec);
        if let Some(rest) = line.strip_prefix("# branch.head ") {
            out.branch = rest.trim().to_string();
        } else if let Some(rest) = line.strip_prefix("# branch.upstream ") {
            out.upstream = rest.trim().to_string();
        } else if let Some(rest) = line.strip_prefix("# branch.ab ") {
            let mut parts = rest.split_whitespace();
            if let Some(a) = parts.next() {
                out.ahead = a.trim_start_matches('+').parse().unwrap_or(0);
            }
            if let Some(b) = parts.next() {
                out.behind = b.trim_start_matches('-').parse().unwrap_or(0);
            }
        } else if let Some(rest) = line.strip_prefix("? ") {
            record_file(&mut out, rest, "U");
        } else if let Some(rest) = line.strip_prefix("1 ") {
            // `1 XY sub mH mI mW hH hI <path>` (8 space-separated fields before path)
            let parts: Vec<&str> = rest.splitn(8, ' ').collect();
            if parts.len() == 8 {
                let badge = badge_from_xy(parts[0]);
                record_file(&mut out, parts[7], badge);
            }
        } else if let Some(rest) = line.strip_prefix("2 ") {
            // Rename/copy: `2 XY ... <path>\0<origPath>\0`
            let parts: Vec<&str> = rest.splitn(9, ' ').collect();
            if parts.len() == 9 {
                record_file(&mut out, parts[8], "R");
            }
            // Skip the following origPath NUL record.
            i += 1;
        } else if let Some(rest) = line.strip_prefix("u ") {
            // Unmerged conflict: 10 fields before path
            let parts: Vec<&str> = rest.splitn(10, ' ').collect();
            if parts.len() == 10 {
                record_file(&mut out, parts[9], "!");
            }
        }
    }
    out
}

fn badge_from_xy(xy: &str) -> &'static str {
    let b = xy.as_bytes();
    let x = *b.first().unwrap_or(&b'.');
    let y = *b.get(1).unwrap_or(&b'.');
    if x == b'U' || y == b'U' {
        "!"
    } else if x == b'D' || y == b'D' {
        "D"
    } else if x == b'R' || y == b'R' {
        "R"
    } else if x == b'A' || y == b'A' {
        "A"
    } else {
        "M"
    }
}

fn priority(badge: &str) -> u8 {
    match badge {
        "!" => 5,
        "M" => 4,
        "D" => 3,
        "R" | "A" => 2,
        "U" => 1,
        _ => 0,
    }
}

fn record_file(summary: &mut GitSummary, rel: &str, badge: &str) {
    let norm = rel.replace('\\', "/").trim_end_matches('/').to_string();
    if norm.is_empty() {
        return;
    }
    summary.files.insert(norm.clone(), badge.to_string());
    // Propagate highest-priority badge upward to ancestor folders.
    let mut slice = norm.as_str();
    while let Some(idx) = slice.rfind('/') {
        let dir = &slice[..idx];
        let replace = summary.dirs.get(dir).is_none_or(|old| priority(badge) > priority(old));
        if replace {
            summary.dirs.insert(dir.to_string(), badge.to_string());
        }
        slice = dir;
    }
}

/// Fetches local/remote branches, tags, remotes and changed files for autocomplete & workflow params.
pub fn refs(dir_path: &str) -> GitRefs {
    let norm = crate::fs_tree::normalize_fs_path(dir_path);
    let path = Path::new(&norm);
    if norm.is_empty() || crate::fs_tree::is_unc_server_only(&norm) || !path.is_dir() {
        return GitRefs::default();
    }
    let mut out = GitRefs::default();
    if let Some(b) = git_cmd(path, &["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"]) {
        out.branches = String::from_utf8_lossy(&b).lines().map(str::trim).filter(|s| !s.is_empty() && !s.ends_with("/HEAD")).take(120).map(String::from).collect();
    }
    if let Some(t) = git_cmd(path, &["tag", "--sort=-creatordate"]) {
        out.tags = String::from_utf8_lossy(&t).lines().map(str::trim).filter(|s| !s.is_empty()).take(60).map(String::from).collect();
    }
    if let Some(r) = git_cmd(path, &["remote"]) {
        out.remotes = String::from_utf8_lossy(&r).lines().map(str::trim).filter(|s| !s.is_empty()).take(20).map(String::from).collect();
    }
    let st = status(dir_path);
    if st.is_repo {
        let mut files: Vec<String> = st.files.keys().cloned().collect();
        files.sort();
        files.truncate(120);
        out.changed_files = files;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn porcelain_v2_parses_branch_ahead_behind_and_propagates_dirs() {
        let sample = [
            "# branch.head dev",
            "# branch.upstream origin/dev",
            "# branch.ab +2 -1",
            "1 .M N... 100644 100644 100644 aaa bbb src/lib/app.ts",
            "? src/new.ts",
            "2 R. N... 100644 100644 100644 aaa bbb R100 src/moved.ts",
            "src/old.ts",
            "u UU N... 100644 100644 100644 100644 a b c docs/conflict.md",
            "",
        ]
        .join("\0");
        let s = parse_porcelain_v2(sample.as_bytes());
        assert_eq!(s.branch, "dev");
        assert_eq!(s.upstream, "origin/dev");
        assert_eq!(s.ahead, 2);
        assert_eq!(s.behind, 1);
        assert_eq!(s.files.get("src/lib/app.ts").map(String::as_str), Some("M"));
        assert_eq!(s.files.get("src/new.ts").map(String::as_str), Some("U"));
        assert_eq!(s.files.get("src/moved.ts").map(String::as_str), Some("R"));
        assert_eq!(s.files.get("docs/conflict.md").map(String::as_str), Some("!"));
        // Modified (M) outranks Untracked (U) in `src`
        assert_eq!(s.dirs.get("src/lib").map(String::as_str), Some("M"));
        assert_eq!(s.dirs.get("src").map(String::as_str), Some("M"));
        assert_eq!(s.dirs.get("docs").map(String::as_str), Some("!"));
    }
}
