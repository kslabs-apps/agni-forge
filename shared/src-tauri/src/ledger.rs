//! Offline local issue ledger (Spec 96 §2, Spec 103 A7).
//!
//! Backed by `ks_utility::journal` inside `<app_data_dir>/ledger/`:
//! - `fault-journal.jsonl`: privacy-safe typed `EventCode` counters with 15-day rolling prune
//!   and 5 MiB cap. Zero paths, filenames, free text, or PII. User-toggleable via Settings.
//! - `user-notes.jsonl`: offline user notes (`bug` | `ux_polish` | `idea`) with `status: "open"`,
//!   auto-tagged with `app`, `version`, `platform`, and `screen_id`. Never auto-pruned at 15d.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use ks_utility::journal::{self, EventCode, FaultJournal, NoteKind, NoteMeta, UserNotesJournal};
use serde::Serialize;

use crate::msg;
use crate::msg::Msg;

pub const APP_ID: &str = "ks-forge";
pub const MAX_NOTE_CHARS: usize = 2000;
const MAX_SCREEN_ID_CHARS: usize = 64;

/// DTO returned to the UI for one offline user note.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerNoteDto {
    pub id: String,
    pub ts: i64,
    pub kind: String,
    pub status: String,
    pub screen_id: String,
    pub text: String,
}

/// Summary status returned to Settings.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerStatusDto {
    pub enabled: bool,
    pub fault_count: usize,
    pub open_note_count: usize,
    pub dir: String,
}

pub struct Ledger {
    dir: PathBuf,
    app_id: String,
    version: String,
    enabled: AtomicBool,
    lock: Mutex<()>,
}

impl Ledger {
    pub fn new(app_data_dir: &Path, version: String, enabled: bool) -> Self {
        Self {
            dir: journal::ledger_dir(app_data_dir),
            app_id: APP_ID.to_string(),
            version,
            enabled: AtomicBool::new(enabled),
            lock: Mutex::new(()),
        }
    }

    #[cfg(test)]
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::Relaxed);
    }

    /// Records a typed privacy-safe fault code into `fault-journal.jsonl` when enabled.
    /// Never panics or propagates IO errors so fault reporting cannot disrupt the caller.
    pub fn record_fault(&self, code: EventCode, duration_ms: Option<u64>) {
        if !self.is_enabled() {
            return;
        }
        let now = now_secs();
        let _guard = self.lock.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let Ok(mut fj) = FaultJournal::load(&self.dir, now) else { return };
        fj.enabled = true;
        match duration_ms {
            Some(ms) => fj.record_with_duration_ms(now, code, ms),
            None => fj.record(now, code),
        }
        let _ = fj.save(&self.dir);
    }

    /// Reads the current fault journal entries (for status display and tests).
    #[allow(dead_code)]
    pub fn read_faults(&self) -> Vec<journal::FaultEntry> {
        let now = now_secs();
        let _guard = self.lock.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        FaultJournal::load(&self.dir, now).map(|fj| fj.entries).unwrap_or_default()
    }

    /// Returns the status summary shown in Settings.
    pub fn status(&self) -> LedgerStatusDto {
        let now = now_secs();
        let _guard = self.lock.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let fault_count = FaultJournal::load(&self.dir, now).map(|fj| fj.entries.len()).unwrap_or(0);
        let open_note_count = UserNotesJournal::load(&self.dir).map(|uj| uj.open_notes().len()).unwrap_or(0);
        LedgerStatusDto {
            enabled: self.is_enabled(),
            fault_count,
            open_note_count,
            dir: self.dir.to_string_lossy().into_owned(),
        }
    }

    /// Adds an offline user note (`bug` | `ux_polish` | `idea`) with `status: "open"`.
    /// Rejects empty text, oversized text, invalid kinds, and pasted credentials/secrets.
    pub fn add_note(&self, kind: &str, screen_id: &str, text: &str) -> Result<LedgerNoteDto, Msg> {
        let parsed_kind = NoteKind::parse(kind).ok_or_else(|| msg!("error.ledgerInvalidKind"))?;
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Err(msg!("error.ledgerEmptyNote"));
        }
        if trimmed.chars().count() > MAX_NOTE_CHARS {
            return Err(msg!("error.ledgerTooLong", max = MAX_NOTE_CHARS));
        }
        if contains_secret(trimmed) {
            return Err(msg!("error.ledgerSecretRejected"));
        }
        let meta = NoteMeta {
            app: self.app_id.clone(),
            version: self.version.clone(),
            platform: current_platform().to_string(),
            screen_id: sanitize_screen_id(screen_id),
        };
        let now = now_secs();
        let _guard = self.lock.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut uj = UserNotesJournal::load(&self.dir).map_err(|e| msg!("error.ledgerWrite", detail = e))?;
        let note = uj.add(now, parsed_kind, &meta, trimmed).clone();
        uj.save(&self.dir).map_err(|e| msg!("error.ledgerWrite", detail = e))?;
        Ok(to_dto(note))
    }

    /// Lists all saved offline user notes (newest first).
    pub fn list_notes(&self) -> Result<Vec<LedgerNoteDto>, Msg> {
        let _guard = self.lock.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let uj = UserNotesJournal::load(&self.dir).map_err(|e| msg!("error.ledgerRead", detail = e))?;
        let mut out: Vec<LedgerNoteDto> = uj.entries.into_iter().map(to_dto).collect();
        out.reverse();
        Ok(out)
    }
}

fn to_dto(n: journal::UserNote) -> LedgerNoteDto {
    LedgerNoteDto {
        id: n.id,
        ts: n.timestamp,
        kind: n.kind.as_str().to_string(),
        status: n.status.as_str().to_string(),
        screen_id: n.screen_id,
        text: n.text,
    }
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

fn current_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

fn sanitize_screen_id(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .take(MAX_SCREEN_ID_CHARS)
        .collect();
    if cleaned.is_empty() { "settings".to_string() } else { cleaned }
}

/// Reads `faultJournalEnabled` from `settings.json`; defaults to `true` when absent.
pub fn fault_journal_enabled(settings_text: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(settings_text)
        .ok()
        .and_then(|v| v.get("faultJournalEnabled").and_then(serde_json::Value::as_bool))
        .unwrap_or(true)
}

/// Maps an IO error from a real app operation to a fixed, privacy-safe `EventCode`.
pub fn io_error_event_code(err: &io::Error) -> EventCode {
    if err.kind() == io::ErrorKind::PermissionDenied {
        return EventCode::OpPermissionDenied;
    }
    if err.kind() == io::ErrorKind::StorageFull || matches!(err.raw_os_error(), Some(28 | 112)) {
        return EventCode::OpDiskFull;
    }
    if err.kind() == io::ErrorKind::InvalidInput {
        return EventCode::OpInvalidName;
    }
    EventCode::SettingsRecovered
}

/// Writes a watched config file (`settings.json`, `workflows.json`, `workspaces.json`) and
/// records a typed fault event if saving fails (Spec 103 A7).
pub fn save_watched_file(file: &crate::watched_file::WatchedFile, text: &str, ledger: &Ledger) -> Result<(), Msg> {
    file.write(text).map_err(|e| {
        ledger.record_fault(io_error_event_code(&e), None);
        msg!("error.settingsWrite", detail = e)
    })
}

/// Rejects obvious secrets, API tokens, private keys, or credential assignments so they
/// never enter `user-notes.jsonl`.
pub fn contains_secret(text: &str) -> bool {
    if text.contains("-----BEGIN ") && text.contains("PRIVATE KEY") {
        return true;
    }
    const PREFIXES: &[&str] = &[
        "sk-",
        "sk_live_",
        "sk_test_",
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "github_pat_",
        "glpat-",
        "AKIA",
        "ASIA",
        "xoxb-",
        "xoxp-",
        "xoxa-",
        "AIza",
        "ya29.",
    ];
    for token in text.split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ',' | ';' | '(' | ')' | '=' | ':')) {
        if PREFIXES.iter().any(|p| token.starts_with(p) && token.len() >= p.len() + 12) {
            return true;
        }
    }
    let lower = text.to_ascii_lowercase();
    if lower.contains("bearer ") || lower.contains("authorization:") {
        return true;
    }
    const KEYS: &[&str] = &[
        "password=",
        "password:",
        "passwd=",
        "secret=",
        "api_key=",
        "apikey=",
        "access_token=",
        "auth_token=",
        "client_secret=",
    ];
    KEYS.iter().any(|k| {
        lower.find(k).is_some_and(|idx| {
            let rest = lower[idx + k.len()..].trim_start();
            !rest.is_empty() && !rest.starts_with([' ', '\n', '\r'])
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::AtomicBool;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ksforge-ledger-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn user_note_saved_open_and_survives_15d_fault_prune() {
        let dir = temp_dir("notes");
        let ledger = Ledger::new(&dir, "0.9.0".into(), true);
        let note = ledger.add_note("ux_polish", "settings", "Please add keyboard shortcut hint").unwrap();
        assert_eq!(note.kind, "ux_polish");
        assert_eq!(note.status, "open");
        assert_eq!(note.screen_id, "settings");
        assert_eq!(ledger.list_notes().unwrap().len(), 1);

        // Even if we load with a timestamp 30 days in the future, open notes remain intact.
        let uj = UserNotesJournal::load(ledger.dir()).unwrap();
        let mut aged = uj.clone();
        assert_eq!(aged.prune_harvested(note.ts + 30 * 86_400, journal::MAX_AGE_SECS), 0);
        assert_eq!(aged.open_notes().len(), 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn secret_paste_guard_rejects_credentials() {
        let dir = temp_dir("secrets");
        let ledger = Ledger::new(&dir, "0.9.0".into(), true);
        let samples = [
            "my key is sk-1234567890abcdefghijklmnop",
            "token ghp_abcdefghijklmnopqrstuvwxyz1234",
            "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9",
            "-----BEGIN RSA PRIVATE KEY-----\nabc",
            "password=supersecretvalue",
            "api_key=abc123def456",
        ];
        for s in samples {
            let err = ledger.add_note("bug", "settings", s).unwrap_err();
            assert_eq!(err.code, "error.ledgerSecretRejected", "should reject: {s}");
        }
        assert!(ledger.list_notes().unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn fault_journal_toggle_disables_recording() {
        let dir = temp_dir("toggle");
        let ledger = Ledger::new(&dir, "0.9.0".into(), false);
        ledger.record_fault(EventCode::OpPermissionDenied, None);
        assert!(ledger.read_faults().is_empty());
        ledger.set_enabled(true);
        ledger.record_fault(EventCode::OpPermissionDenied, Some(120));
        let faults = ledger.read_faults();
        assert_eq!(faults.len(), 1);
        assert_eq!(faults[0].code, EventCode::OpPermissionDenied);
        assert_eq!(faults[0].bucket, Some(journal::DurationBucket::Ms100To500));
        let _ = std::fs::remove_dir_all(&dir);
    }

    // Spec 103 A7 / D80: trigger a real settings save failure through `save_watched_file`
    // (target path is a directory so atomic write fails with a real OS error) and assert
    // the fault entry is recorded in `fault-journal.jsonl`.
    #[test]
    fn a7_real_settings_save_failure_records_fault() {
        let dir = temp_dir("real-save-fail");
        let ledger = Ledger::new(&dir, "0.9.0".into(), true);
        let target_is_dir = dir.join("settings.json");
        std::fs::create_dir_all(&target_is_dir).unwrap();
        let file = crate::watched_file::WatchedFile::new(target_is_dir, Arc::new(AtomicBool::new(true)));

        let err = save_watched_file(&file, "{\"theme\":\"dark\"}", &ledger).unwrap_err();
        assert_eq!(err.code, "error.settingsWrite");

        let faults = ledger.read_faults();
        assert_eq!(faults.len(), 1, "expected real write failure to record 1 fault");
        assert!(dir.join("ledger").join(journal::FAULT_JOURNAL_FILE).is_file());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn fault_journal_enabled_defaults_true() {
        assert!(fault_journal_enabled("{}"));
        assert!(fault_journal_enabled("not json"));
        assert!(fault_journal_enabled("{\"faultJournalEnabled\":true}"));
        assert!(!fault_journal_enabled("{\"faultJournalEnabled\":false}"));
    }
}
