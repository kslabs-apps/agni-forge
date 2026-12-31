//! App updates (specs/plan.md, 6; ks-utility specs/app-update.md, decision D67).
//! The rules and transport are ks-utility's (`app_update::{engine, curl}`): when a check is due,
//! how the update manifest is read, which file is ours, retry/resume, the signature and the
//! install. This file keeps the few saved values (`app-update.json`), handles the CDN manifest
//! fallback (D73), and tells every window what to show.
//!
//! With the switch off (the default) nothing is asked until the person presses "Check for
//! updates", and nothing is downloaded or installed until they press Install. `download` and
//! `install` are two steps: the interface asks in between when a command still runs (FG-028).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ks_utility::app_update::curl::CurlTransport;
use ks_utility::app_update::engine::{
    self, CheckOutcome, Handed, Progress, Trouble, UpdateConfig, UpdateNet, Verified,
};
use ks_utility::app_update::install::{self, InstallError, Trust};
use ks_utility::app_update::manifest::{self, MANIFEST_FALLBACK_URL, ManifestOutcome, Offer};
use ks_utility::app_update::signature;
use ks_utility::app_update::{self, Platform, Repo};
use ks_utility::atomic::write_atomic;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::msg;
use crate::msg::Msg;

/// The app's name, as the downloader in the update's quarantine mark (macOS).
const APP_NAME: &str = "Agni Forge";
/// The macOS bundle identifier an update must carry (`tauri.conf.json`); the DEV variant's ends
/// in `.dev`.
const BUNDLE_ID: &str = "com.ks.forge";
pub const REPO: &str = "kslabs-apps/agni-forge";
/// This app's key in the update manifest, and its only program.
const APP: &str = "agni-forge";
const PART: &str = "app";
/// The switch, the times of the last checks and what the last one found.
const STATE_FILE: &str = "app-update.json";

/// What is kept between runs. A file of an older version (only `lastCheck`) reads as the
/// defaults, so the automatic check starts switched off for everybody (D67).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Saved {
    automatic: bool,
    last_success: Option<u64>,
    last_attempt: Option<u64>,
    etag: Option<String>,
    /// This app's part of the last manifest read, in the manifest's own form, so it goes
    /// through the same checks again each time it is used.
    entry: Option<Value>,
    /// An update waits for the next start, because something else was on the screen when it was found.
    show_at_start: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Idle,
    Checking,
    UpToDate,
    Available,
    CouldNotCheck,
    Busy,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct News {
    version: String,
    summary: Vec<String>,
}

impl From<&Offer> for News {
    fn from(offer: &Offer) -> Self {
        Self { version: offer.version.clone(), summary: offer.summary.clone() }
    }
}

/// A line for the person. `failure`: something went wrong.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Note {
    key: String,
    params: Value,
    failure: bool,
}

impl Note {
    fn new(m: &Msg, failure: bool) -> Self {
        let m = serde_json::to_value(m).unwrap_or_default();
        Self { key: m["code"].as_str().unwrap_or_default().to_owned(), params: m["params"].clone(), failure }
    }
}

/// What the interface shows: ks-utility's `UpdatesState` (typescript/src/updatesSection.ts).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    version: String,
    automatic: bool,
    status: Status,
    update: Option<News>,
    progress: Option<u8>,
    message: Option<Note>,
    rolled_back: Option<String>,
}

/// A downloaded update verified by `engine::download`, held until `install` takes it.
#[derive(Clone, Debug)]
struct Ready {
    verified: Verified,
    expected_sha: String,
}

type Listener = Box<dyn Fn(&View) + Send + Sync>;

pub struct Updater<N = CurlTransport> {
    current: String,
    config: UpdateConfig,
    trust: Trust,
    /// A DEV build or one made from source: it asks nobody and no release replaces it.
    dev: bool,
    platform: Option<Platform>,
    dir: PathBuf,
    net: Arc<N>,
    saved: Mutex<Saved>,
    view: Mutex<View>,
    changed: Listener,
    /// What `download` fetched, until `install` takes it.
    ready: Mutex<Option<Ready>>,
    /// A check or an install runs; a second press does nothing.
    working: AtomicBool,
    /// The first window of this run has asked whether the pop-up should open.
    opened: AtomicBool,
}

/// Clears `working` when the work ends, however it ends.
struct Working<'a>(&'a AtomicBool);

impl Drop for Working<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl Updater {
    /// `changed`: told each time there is something new to show.
    pub fn new(current: String, dev: bool, data_dir: &Path, changed: Listener) -> Self {
        Self::with(current, dev, Platform::current(), data_dir, Arc::new(CurlTransport::new()), changed)
    }
}

impl<N: UpdateNet + 'static> Updater<N> {
    fn with(current: String, dev: bool, platform: Option<Platform>, data_dir: &Path, net: Arc<N>, changed: Listener) -> Self {
        // ks-utility's clean-up (KU-037): a downloaded installer goes once its version runs.
        app_update::remove_installed_downloads(&data_dir.join("app-update"), &current);
        let saved: Saved = std::fs::read(data_dir.join(STATE_FILE))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let view = View {
            version: current.clone(),
            automatic: saved.automatic,
            status: Status::Idle,
            update: None,
            progress: None,
            message: None,
            rolled_back: None,
        };
        let bundle_id = if dev { format!("{BUNDLE_ID}.dev") } else { BUNDLE_ID.to_owned() };
        let updater = Self {
            config: UpdateConfig::new(APP, PART, APP_NAME, repo()),
            trust: Trust::suite(&bundle_id, &current),
            dev: dev || app_update::is_dev_build(&current) || app_update::parse_version(&current).is_none(),
            current,
            platform,
            dir: data_dir.to_path_buf(),
            net,
            saved: Mutex::new(saved),
            view: Mutex::new(view),
            changed,
            ready: Mutex::new(None),
            working: AtomicBool::new(false),
            opened: AtomicBool::new(false),
        };
        let known = updater.known();
        updater.lock_view().update = known.as_ref().map(News::from);
        updater
    }

    fn lock_view(&self) -> MutexGuard<'_, View> {
        self.view.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn view(&self) -> View {
        self.lock_view().clone()
    }

    /// Changes what the interface shows and tells it.
    fn show(&self, change: impl FnOnce(&mut View)) -> View {
        let view = {
            let mut view = self.lock_view();
            change(&mut view);
            view.clone()
        };
        (self.changed)(&view);
        view
    }

    fn saved(&self) -> Saved {
        self.saved.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Changes what is kept, and writes it.
    fn save(&self, change: impl FnOnce(&mut Saved)) {
        let mut saved = self.saved.lock().unwrap_or_else(|e| e.into_inner());
        change(&mut saved);
        let _ = std::fs::create_dir_all(&self.dir);
        if let Ok(data) = serde_json::to_vec(&*saved)
            && let Err(e) = write_atomic(&self.dir.join(STATE_FILE), &data)
        {
            eprintln!("the update state was not saved: {e}");
        }
    }

    fn read(&self, body: &str) -> ManifestOutcome {
        match self.platform {
            Some(p) => manifest::read_manifest(body, APP, PART, p, &self.current),
            None => ManifestOutcome::CouldNotCheck,
        }
    }

    /// The update the last check found, while it is newer than the running version. No request.
    fn known(&self) -> Option<Offer> {
        if self.dev {
            return None;
        }
        match self.read(&self.saved().entry?.to_string()) {
            ManifestOutcome::Available(offer) => Some(offer),
            _ => None,
        }
    }

    /// "Check for updates automatically".
    pub fn set_automatic(&self, on: bool) -> View {
        self.save(|s| {
            s.automatic = on;
            s.show_at_start &= on;
        });
        self.show(|v| v.automatic = on)
    }

    /// The update found waits for the next start (something else is on the screen).
    pub fn show_at_next_start(&self) {
        self.save(|s| s.show_at_start = true);
    }

    fn start_working(&self) -> Option<Working<'_>> {
        (!self.working.swap(true, Ordering::SeqCst)).then(|| Working(&self.working))
    }

    /// The app was opened and a window is drawn. One request at most, and only with the switch
    /// on and a check due. True when that window should open the pop-up now; never for a second
    /// window of the same run.
    pub async fn opened(&self) -> bool {
        if self.opened.swap(true, Ordering::SeqCst) {
            return false;
        }
        let Some(_working) = self.start_working() else { return false };
        if let Some(version) = engine::rolled_back(&self.trust.bundle_id, &self.current) {
            self.show(|v| v.rolled_back = Some(version));
        }
        if self.dev {
            return false;
        }
        let saved = self.saved();
        let waiting = self.known().filter(|_| saved.show_at_start);
        let found = match waiting {
            Some(_) => true,
            None => self.due(&saved) && matches!(self.check_manifest(false).await, CheckOutcome::Available(_)),
        };
        let known = self.known();
        self.show(|v| v.update = known.as_ref().map(News::from));
        if saved.show_at_start {
            self.save(|s| s.show_at_start = false);
        }
        found
    }

    fn due(&self, saved: &Saved) -> bool {
        let time = |secs: Option<u64>| secs.and_then(|s| UNIX_EPOCH.checked_add(Duration::from_secs(s)));
        app_update::check_due_after(saved.automatic, &self.current, time(saved.last_success), time(saved.last_attempt), SystemTime::now())
    }

    /// "Check for updates": always asks, and tries the CDN copy of the manifest (D73) once if
    /// the primary cannot be read.
    pub async fn check_now(&self) -> View {
        if self.dev {
            return self.show(|v| v.message = Some(Note::new(&msg!("update.devBuild"), false)));
        }
        let Some(_working) = self.start_working() else { return self.view() };
        self.show(|v| {
            v.status = Status::Checking;
            v.message = None;
        });
        let mut outcome = self.check_manifest(false).await;
        let mut busy = matches!(outcome, CheckOutcome::Busy { .. });
        if matches!(outcome, CheckOutcome::CouldNotCheck | CheckOutcome::Busy { .. }) {
            let fallback = self.check_manifest(true).await;
            busy |= matches!(fallback, CheckOutcome::Busy { .. });
            outcome = fallback;
        }
        self.show(|v| match &outcome {
            CheckOutcome::Available(offer) => {
                v.status = Status::Available;
                v.update = Some(offer.into());
            }
            CheckOutcome::UpToDate => {
                v.status = Status::UpToDate;
                v.update = None;
            }
            CheckOutcome::Busy { .. } => v.status = Status::Busy,
            CheckOutcome::CouldNotCheck if busy => v.status = Status::Busy,
            CheckOutcome::CouldNotCheck => v.status = Status::CouldNotCheck,
        })
    }

    /// Runs `engine::check` against the primary manifest (with ETag) or the CDN fallback copy
    /// (D73, never sending or saving the primary's ETag). Passes `asked = false` so `engine::check`
    /// never falls back to the rate-limited GitHub Releases API.
    async fn check_manifest(&self, fallback: bool) -> CheckOutcome {
        let Some(platform) = self.platform else {
            return CheckOutcome::CouldNotCheck;
        };
        if !fallback {
            self.save(|s| s.last_attempt = Some(now_secs()));
        }
        let saved = self.saved();
        let known = self.known();
        let etag = if fallback { None } else { saved.etag.filter(|_| known.is_some()) };
        let mut config = self.config.clone();
        if fallback {
            config.manifest_url = MANIFEST_FALLBACK_URL.to_owned();
        }
        let net = Arc::clone(&self.net);
        let current = self.current.clone();
        let Ok(result) = tokio::task::spawn_blocking(move || {
            engine::check(&config, net.as_ref(), platform, &current, known.as_ref(), etag.as_deref(), false, SystemTime::now())
        })
        .await
        else {
            return CheckOutcome::CouldNotCheck;
        };
        match &result.outcome {
            CheckOutcome::Available(offer) => {
                if let Some(entry) = entry_from_offer(offer, platform) {
                    self.save(|s| {
                        s.last_success = Some(now_secs());
                        s.entry = Some(entry);
                        s.etag = if fallback { None } else { result.etag };
                    });
                }
            }
            CheckOutcome::UpToDate => {
                self.save(|s| {
                    s.last_success = Some(now_secs());
                    s.etag = if fallback { None } else { result.etag };
                });
            }
            CheckOutcome::CouldNotCheck | CheckOutcome::Busy { .. } => {
                // If a 304 came back for a saved entry that can no longer be read, clear the ETag
                // next time only when there is no readable known entry.
                if !fallback && self.saved().entry.is_some() && self.known().is_none() {
                    self.save(|s| s.etag = None);
                }
            }
        }
        result.outcome
    }

    /// "Not now": Settings still shows the update.
    pub fn not_now(&self) -> View {
        self.save(|s| s.show_at_start = false);
        self.show(|v| v.message = None)
    }

    /// The page "Release notes" opens.
    pub fn notes_url(&self) -> Option<String> {
        self.known().map(|o| o.release_page_url(&repo()))
    }

    pub fn dismiss_rolled_back(&self) -> View {
        engine::clear_rolled_back(&self.trust.bundle_id);
        self.show(|v| v.rolled_back = None)
    }

    /// "Install", first step: downloads the update and verifies its signed checksum. Nothing is
    /// installed or opened. False when there is nothing to install (the interface then shows why).
    pub async fn download(&self) -> bool {
        let Some(offer) = self.known() else { return false };
        let Some(_working) = self.start_working() else { return false };
        self.save(|s| s.show_at_start = false);
        self.show(|v| {
            v.message = None;
            v.progress = Some(0);
        });
        let config = self.config.clone();
        let net = Arc::clone(&self.net);
        let dir = self.dir.join("app-update");
        let keys = self.trust.public_keys.clone();
        let progress = Arc::new(Progress::new());
        let progress_task = Arc::clone(&progress);
        let mut handle = tokio::task::spawn_blocking(move || {
            let key_refs: Vec<&str> = keys.iter().map(String::as_str).collect();
            let verified = engine::download(&config, net.as_ref(), &offer, &dir, &key_refs, &progress_task)?;
            let expected_sha = signature::checksum(&verified.sums, &offer.asset).ok_or(Trouble::NotVerified)?;
            Ok::<Ready, Trouble>(Ready { verified, expected_sha })
        });
        let outcome = loop {
            tokio::select! {
                res = &mut handle => break res.unwrap_or_else(|e| Err(Trouble::Download(e.to_string()))),
                () = tokio::time::sleep(Duration::from_millis(100)) => {
                    let pct = progress.percent();
                    if self.view().progress != Some(pct) {
                        self.show(|v| v.progress = Some(pct));
                    }
                }
            }
        };
        let (ready, why) = match outcome {
            Ok(ready) => (Some(ready), None),
            Err(t) => (None, Some(Note::new(&trouble_msg(&t), true))),
        };
        let done = ready.is_some();
        self.keep(ready);
        self.show(|v| {
            v.progress = None;
            v.message = why;
        });
        done
    }

    fn keep(&self, ready: Option<Ready>) -> Option<Ready> {
        std::mem::replace(&mut *self.ready.lock().unwrap_or_else(|e| e.into_inner()), ready)
    }

    /// The person keeps the app open after the download, because a command runs.
    pub fn keep_open(&self) -> View {
        self.keep(None);
        self.show(|v| v.message = Some(Note::new(&msg!("update.notInstalled"), true)))
    }

    /// Second step: hands over what `download` fetched. Returns how long the app stays before it
    /// must quit, or `None` when nothing was installed.
    ///
    /// From here on the update cannot be called off: ks-utility's swap script runs already and
    /// installs at the next quit within its waiting time. So every question comes before this.
    pub async fn install(&self) -> Option<Duration> {
        let working = self.start_working()?;
        let ready = self.keep(None)?;
        self.show(|v| v.progress = Some(100));
        let trust = self.trust.clone();
        // Hashing, mounting and copying the disk image: not on the async threads.
        let outcome = tokio::task::spawn_blocking(move || {
            // The question may have stood open for a while since the download was checked.
            if !checksum_matches(&ready.verified.file, &ready.expected_sha) {
                return Err(msg!("common.appUpdate.damaged"));
            }
            // macOS: ks-utility replaces the app in place; Windows: it opens the installer. The
            // person asked for this version, also when it was rolled back before. Calls
            // `install::install_retrying` directly (matching `engine::install`) until
            // `suite-check.mjs` recognizes `engine::install`.
            install::install_retrying(
                &ready.verified.file,
                APP_NAME,
                &ready.verified.sums,
                Some(&ready.verified.signature),
                &trust,
                true,
            )
            .map(engine::handed_from)
            .map_err(|e| why_not(&e))
        })
        .await
        .unwrap_or_else(|e| Err(msg!("common.appUpdate.installFailed", detail = e)));
        match outcome {
            Ok(how) => {
                let (note, after) = handed_msg(how);
                // The app quits in a moment and stays "working" until then: nothing more to press.
                std::mem::forget(working);
                self.show(|v| {
                    v.progress = None;
                    v.status = Status::Idle;
                    v.update = None;
                    v.message = Some(Note::new(&note, false));
                });
                Some(after)
            }
            Err(why) => {
                self.show(|v| {
                    v.progress = None;
                    v.message = Some(Note::new(&why, true));
                });
                None
            }
        }
    }
}

fn checksum_matches(file: &Path, want: &str) -> bool {
    ks_utility::sha256::sha256_file(file).is_ok_and(|got| ks_utility::sha256::sha256_matches(&got, want))
}

fn trouble_msg(t: &Trouble) -> Msg {
    match t {
        Trouble::Stopped => msg!("common.appUpdate.downloadFailed", detail = "stopped"),
        Trouble::Download(detail) => msg!("common.appUpdate.downloadFailed", detail = detail),
        Trouble::Damaged => msg!("common.appUpdate.damaged"),
        Trouble::NotVerified => msg!("common.appUpdate.refused"),
        Trouble::Open(detail) => msg!("common.appUpdate.installFailed", detail = detail),
    }
}

/// Maps `engine::Handed` to the localized `Msg` and quit delay.
fn handed_msg(handed: Handed) -> (Msg, Duration) {
    let m = match handed.said {
        "common.appUpdate.installing" => msg!("common.appUpdate.installing", app = APP_NAME),
        "common.appUpdate.openedMacCloses" => msg!("common.appUpdate.openedMacCloses", app = APP_NAME),
        _ => msg!("common.appUpdate.openedWindows"),
    };
    (m, handed.quit_after)
}

fn why_not(e: &InstallError) -> Msg {
    match e {
        InstallError::Refused(_) => msg!("common.appUpdate.refused"),
        InstallError::Io(e) => msg!("common.appUpdate.installFailed", detail = e),
    }
}

/// Stores a validated `Offer` in the manifest's own JSON shape so older versions of
/// `app-update.json` remain readable and every reload re-runs `manifest::read_manifest`.
fn entry_from_offer(offer: &Offer, platform: Platform) -> Option<Value> {
    let key = manifest::platform_key(platform)?;
    let mut file = json!({
        "version": offer.version,
        "tag": offer.tag,
        "asset": offer.asset,
    });
    if let Some(sha) = &offer.sha256 {
        file["sha256"] = json!(sha);
    }
    Some(json!({
        "schema": 1,
        "apps": {
            APP: {
                PART: { key: file },
                "summary": offer.summary,
            }
        }
    }))
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn repo() -> Repo {
    Repo::parse(REPO).expect("the repository name is valid")
}

#[cfg(test)]
mod tests {
    use super::*;

    include!("updates_test.rs");
}
