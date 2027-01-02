//! Local-only command history store (`history.jsonl`), secret redaction, optional read-only
//! Day-1 import from existing shell history files, and frecency ranking for autocomplete and
//! History-to-Workflow conversion. Never sends anything over the network.

use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

pub const FILE_NAME: &str = "history.jsonl";
const DEFAULT_MAX_ENTRIES: usize = 20_000;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub command: String,
    pub cwd: String,
    pub exit_code: i32,
    pub duration_ms: u64,
    pub timestamp_ms: u64,
    pub shell: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RankedHistory {
    pub command: String,
    pub cwd: String,
    pub exit_code: i32,
    pub count: u32,
    pub last_ms: u64,
    pub score: f64,
}

pub struct HistoryStore {
    path: PathBuf,
    entries: Mutex<Vec<HistoryEntry>>,
}

impl HistoryStore {
    pub fn new(dir: &Path) -> Self {
        let path = dir.join(FILE_NAME);
        let loaded = load_jsonl(&path);
        Self { path, entries: Mutex::new(loaded) }
    }

    /// Records a command unless it starts with whitespace (HISTCONTROL ignorespace) or looks
    /// like it contains an inline secret/token/password.
    pub fn record(&self, raw_cmd: &str, cwd: &str, exit_code: i32, duration_ms: u64, shell: &str, max_entries: usize) -> bool {
        if raw_cmd.is_empty() || raw_cmd.starts_with(' ') || raw_cmd.starts_with('\t') {
            return false;
        }
        let command = raw_cmd.trim().to_string();
        if command.is_empty() || command.len() > 4096 || contains_secret(&command) {
            return false;
        }
        let entry = HistoryEntry {
            command,
            cwd: cwd.to_string(),
            exit_code,
            duration_ms,
            timestamp_ms: now_ms(),
            shell: shell.to_string(),
        };
        let cap = if max_entries == 0 { DEFAULT_MAX_ENTRIES } else { max_entries.min(50_000) };
        let Ok(mut list) = self.entries.lock() else { return false };
        list.push(entry.clone());
        let needs_compact = list.len() > cap + 500;
        if needs_compact {
            let drain = list.len().saturating_sub(cap);
            list.drain(0..drain);
            self.write_all_locked(&list);
        } else {
            self.append_one(&entry);
        }
        true
    }

    /// Returns recent entries (newest first), optionally filtered by query and CWD.
    pub fn query(&self, prefix_or_query: &str, cwd: &str, limit: usize, only_prefix: bool) -> Vec<RankedHistory> {
        let Ok(list) = self.entries.lock() else { return Vec::new() };
        rank_history(&list, prefix_or_query, cwd, now_ms(), limit, only_prefix)
    }

    pub fn recent(&self, limit: usize) -> Vec<HistoryEntry> {
        let Ok(list) = self.entries.lock() else { return Vec::new() };
        list.iter().rev().take(limit.min(500)).cloned().collect()
    }

    pub fn clear(&self) {
        if let Ok(mut list) = self.entries.lock() {
            list.clear();
        }
        let _ = fs::remove_file(&self.path);
    }

    /// Read-only Day-1 import from existing shell history files when Agni Forge history is empty.
    pub fn import_shell_histories_if_empty(&self, home: &Path) -> usize {
        let Ok(mut list) = self.entries.lock() else { return 0 };
        if !list.is_empty() {
            return 0;
        }
        let imported = read_shell_histories(home);
        let count = imported.len();
        if count > 0 {
            list.extend(imported);
            self.write_all_locked(&list);
        }
        count
    }

    fn append_one(&self, entry: &HistoryEntry) {
        if let Some(dir) = self.path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        if let Ok(line) = serde_json::to_string(entry)
            && let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&self.path)
        {
            let _ = writeln!(f, "{line}");
        }
    }

    fn write_all_locked(&self, list: &[HistoryEntry]) {
        if let Some(dir) = self.path.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let mut buf = Vec::with_capacity(list.len() * 80);
        for e in list {
            if let Ok(line) = serde_json::to_string(e) {
                buf.extend_from_slice(line.as_bytes());
                buf.push(b'\n');
            }
        }
        let _ = ks_utility::atomic::write_atomic(&self.path, &buf);
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn load_jsonl(path: &Path) -> Vec<HistoryEntry> {
    let Ok(text) = fs::read_to_string(path) else { return Vec::new() };
    let mut out = Vec::new();
    for line in text.lines() {
        if let Ok(e) = serde_json::from_str::<HistoryEntry>(line) {
            out.push(e);
        }
    }
    if out.len() > DEFAULT_MAX_ENTRIES {
        let drain = out.len() - DEFAULT_MAX_ENTRIES;
        out.drain(0..drain);
    }
    out
}

/// Detects inline secrets/tokens/passwords so they are never persisted in Agni Forge history.
pub fn contains_secret(cmd: &str) -> bool {
    let lower = cmd.to_ascii_lowercase();
    const PATTERNS: &[&str] = &[
        "password=", "passwd=", "secret=", "api_key=", "apikey=", "access_token=",
        "auth_token=", "private_key=", "token=", "authorization: bearer", "authorization: basic",
        "--password ", "-p=", "ghp_", "gho_", "sk-", "akia", "xoxb-", "xoxp-",
    ];
    if PATTERNS.iter().any(|p| lower.contains(p)) {
        return true;
    }
    // Basic-auth credentials embedded in URLs: `https://user:pass@host`
    if let Some(idx) = lower.find("://") {
        let after = &lower[idx + 3..];
        let host_part = after.split(['/', ' ', '"', '\'']).next().unwrap_or("");
        if let Some((creds, _)) = host_part.split_once('@')
            && creds.contains(':')
        {
            return true;
        }
    }
    false
}

/// Frecency ranking: combines frequency, recency decay, same-CWD boost, and exit-code-0 boost.
pub fn rank_history(entries: &[HistoryEntry], query: &str, cwd: &str, now: u64, limit: usize, only_prefix: bool) -> Vec<RankedHistory> {
    let q = query.trim();
    let ql = q.to_ascii_lowercase();
    let mut agg: HashMap<String, (u32, u64, String, i32, f64)> = HashMap::new();
    for e in entries {
        if !ql.is_empty() {
            let cl = e.command.to_ascii_lowercase();
            let matched = if only_prefix { cl.starts_with(&ql) && cl.len() > ql.len() } else { cl.contains(&ql) };
            if !matched {
                continue;
            }
        }
        // Failed commands should not appear as prefix ghost suggestions.
        if only_prefix && e.exit_code != 0 {
            continue;
        }
        let age_hours = now.saturating_sub(e.timestamp_ms) as f64 / 3_600_000.0;
        let recency = 1.0 / (1.0 + age_hours / 48.0);
        let cwd_boost = if !cwd.is_empty() && e.cwd == cwd { 2.4 } else { 1.0 };
        let ok_boost = if e.exit_code == 0 { 1.25 } else { 0.35 };
        let weight = recency * cwd_boost * ok_boost;
        let slot = agg.entry(e.command.clone()).or_insert((0, 0, e.cwd.clone(), e.exit_code, 0.0));
        slot.0 += 1;
        if e.timestamp_ms >= slot.1 {
            slot.1 = e.timestamp_ms;
            slot.2 = e.cwd.clone();
            slot.3 = e.exit_code;
        }
        slot.4 += weight;
    }
    let mut ranked: Vec<RankedHistory> = agg
        .into_iter()
        .map(|(command, (count, last_ms, cwd, exit_code, score))| RankedHistory {
            command,
            cwd,
            exit_code,
            count,
            last_ms,
            score,
        })
        .collect();
    ranked.sort_by(|a, b| b.score.total_cmp(&a.score).then_with(|| b.last_ms.cmp(&a.last_ms)));
    ranked.truncate(limit.clamp(1, 200));
    ranked
}

/// Read-only parser for existing zsh, bash, fish, and PowerShell history files.
fn read_shell_histories(home: &Path) -> Vec<HistoryEntry> {
    let mut out = Vec::new();
    let ts = now_ms().saturating_sub(86_400_000);

    // zsh: `: 1700000000:0;cmd` or plain lines
    if let Ok(bytes) = fs::read(home.join(".zsh_history")) {
        let text = String::from_utf8_lossy(&bytes);
        for line in text.lines().rev().take(1500).collect::<Vec<_>>().into_iter().rev() {
            let cmd = if let Some(rest) = line.strip_prefix(": ") {
                rest.split_once(';').map(|(_, c)| c).unwrap_or("")
            } else {
                line
            };
            push_imported(&mut out, cmd, "zsh", ts);
        }
    }
    // bash: plain lines (skip `#timestamp` lines)
    if let Ok(bytes) = fs::read(home.join(".bash_history")) {
        let text = String::from_utf8_lossy(&bytes);
        for line in text.lines().rev().take(1500).collect::<Vec<_>>().into_iter().rev() {
            if !line.starts_with('#') {
                push_imported(&mut out, line, "bash", ts);
            }
        }
    }
    // fish: `- cmd: ...`
    if let Ok(text) = fs::read_to_string(home.join(".local/share/fish/fish_history")) {
        for line in text.lines().rev().take(1500).collect::<Vec<_>>().into_iter().rev() {
            if let Some(cmd) = line.strip_prefix("- cmd: ") {
                push_imported(&mut out, cmd, "fish", ts);
            }
        }
    }
    // PowerShell PSReadLine (Windows)
    #[cfg(windows)]
    if let Some(appdata) = std::env::var_os("APPDATA") {
        let ps = PathBuf::from(appdata).join("Microsoft/Windows/PowerShell/PSReadLine/ConsoleHost_history.txt");
        if let Ok(text) = fs::read_to_string(ps) {
            for line in text.lines().rev().take(1500).collect::<Vec<_>>().into_iter().rev() {
                push_imported(&mut out, line, "pwsh", ts);
            }
        }
    }
    out
}

fn push_imported(out: &mut Vec<HistoryEntry>, raw: &str, shell: &str, ts: u64) {
    if raw.starts_with(' ') || raw.starts_with('\t') {
        return;
    }
    let cmd = raw.trim();
    if cmd.is_empty() || cmd.len() > 1024 || contains_secret(cmd) {
        return;
    }
    out.push(HistoryEntry {
        command: cmd.to_string(),
        cwd: String::new(),
        exit_code: 0,
        duration_ms: 0,
        timestamp_ms: ts,
        shell: shell.to_string(),
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_secrets_and_ignores_leading_space() {
        assert!(contains_secret("API_KEY=abc123 curl example.com"));
        assert!(contains_secret("curl -H 'Authorization: Bearer xyz' https://a.com"));
        assert!(contains_secret("git clone https://user:pass@github.com/a/b.git"));
        assert!(!contains_secret("git commit -m 'update docs'"));

        let d = std::env::temp_dir().join(format!("ksforge-hist-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        let store = HistoryStore::new(&d);
        assert!(!store.record(" secret-leading-space", "/tmp", 0, 10, "zsh", 100));
        // issue: FG-041
        assert!(!store.record("  export TOKEN=abc", "/tmp", 0, 10, "zsh", 100));
        assert!(!store.record("\texport PASS=123", "/tmp", 0, 10, "zsh", 100));
        assert!(!store.record("TOKEN=ghp_12345 echo hi", "/tmp", 0, 10, "zsh", 100));
        assert!(store.record("cargo test", "/proj/a", 0, 500, "zsh", 100));
        assert!(store.record("cargo test --release", "/proj/b", 0, 800, "zsh", 100));
        assert!(store.record("cargo broken", "/proj/a", 1, 20, "zsh", 100));

        // Prefix query excludes exit != 0 and prioritizes matching CWD.
        let hits = store.query("cargo ", "/proj/a", 10, true);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].command, "cargo test");
        let _ = fs::remove_dir_all(&d);
    }
}
