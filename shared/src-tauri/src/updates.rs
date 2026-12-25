//! App updates (specs/plan.md, 6; ks-utility specs/app-update.md, decision D67).
//! The rules are ks-utility's: when a check is due, how the update manifest is read, which file
//! is ours, the signature and the install. This file makes the requests, keeps the few saved
//! values (`app-update.json`) and tells every window what to show.
//!
//! With the switch off (the default) nothing is asked until the person presses "Check for
//! updates", and nothing is downloaded or installed until they press Install. `download` and
//! `install` are two steps: the interface asks in between when a command still runs (FG-028).

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures_util::StreamExt;
use ks_utility::app_update::install::{InstallError, Installation, Trust};
use ks_utility::app_update::manifest::{self, MANIFEST_FALLBACK_URL, MANIFEST_URL, ManifestOutcome, Offer};
use ks_utility::app_update::signature;
use ks_utility::app_update::{self, MANIFEST_MAX_BYTES, Platform, Repo, confirm};
use ks_utility::atomic::write_atomic;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;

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
/// `SHA256SUMS` and its signature are small.
const MAX_SUMS_BYTES: usize = 64 * 1024;
/// Far above any installer of ours; the signed checksum decides what is installed.
const MAX_INSTALLER_BYTES: u64 = 512 * 1024 * 1024;
/// Without an answer, or without another byte, for this long a request has failed.
const TIMEOUT: Duration = Duration::from_secs(30);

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

fn is_busy_error(e: &str) -> bool {
    e.split(|c: char| !c.is_ascii_digit()).filter_map(|p| p.parse::<u16>().ok()).any(app_update::is_rate_limited)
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

/// A small text, or the answer that the one kept from before is still the newest.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Fetched {
    NotModified,
    Text { body: String, etag: Option<String> },
}

/// How the updater reaches the network; the tests have one of their own.
pub trait Net: Send + Sync {
    fn get(&self, url: &str, max: usize, etag: Option<&str>) -> impl Future<Output = Result<Fetched, String>> + Send;
    /// Saves `url` in `file`; `progress` is told the percentage.
    fn save(&self, url: &str, file: &Path, progress: impl Fn(u8) + Send + Sync) -> impl Future<Output = Result<(), String>> + Send;
}

pub struct Web;

impl Web {
    async fn ask(url: &str, etag: Option<&str>) -> Result<reqwest::Response, String> {
        let client = reqwest::Client::builder().connect_timeout(TIMEOUT).read_timeout(TIMEOUT).build().map_err(|e| e.to_string())?;
        let mut request = client.get(url);
        for (name, value) in repo().request_headers() {
            request = request.header(name, value);
        }
        if let Some(etag) = etag {
            request = request.header("If-None-Match", etag);
        }
        let answer = request.send().await.map_err(|e| e.without_url().to_string())?;
        match answer.status().as_u16() {
            200 => Ok(answer),
            304 if etag.is_some() => Ok(answer),
            code => Err(format!("HTTP {code}")),
        }
    }
}

impl Net for Web {
    async fn get(&self, url: &str, max: usize, etag: Option<&str>) -> Result<Fetched, String> {
        let answer = Self::ask(url, etag).await?;
        if answer.status().as_u16() == 304 {
            return Ok(Fetched::NotModified);
        }
        let etag = answer.headers().get("etag").and_then(|v| v.to_str().ok()).map(str::to_owned);
        let mut body = Vec::new();
        let mut stream = answer.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| e.without_url().to_string())?;
            if body.len() + chunk.len() > max {
                return Err("response too large".into());
            }
            body.extend_from_slice(&chunk);
        }
        Ok(Fetched::Text { body: String::from_utf8(body).map_err(|e| e.to_string())?, etag })
    }

    async fn save(&self, url: &str, file: &Path, progress: impl Fn(u8) + Send + Sync) -> Result<(), String> {
        let answer = Self::ask(url, None).await?;
        let total = answer.content_length();
        let mut out = tokio::fs::File::create(file).await.map_err(|e| e.to_string())?;
        let mut stream = answer.bytes_stream();
        let mut received: u64 = 0;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| e.without_url().to_string())?;
            received += chunk.len() as u64;
            if received > MAX_INSTALLER_BYTES {
                return Err("response too large".into());
            }
            out.write_all(&chunk).await.map_err(|e| e.to_string())?;
            progress(percent(received, total));
        }
        out.flush().await.map_err(|e| e.to_string())
    }
}

/// A downloaded update whose checksum the suite's signature vouches for.
#[derive(Clone, Debug)]
struct Files {
    installer: PathBuf,
    sha256: String,
    sums: String,
    signature: String,
}

type Listener = Box<dyn Fn(&View) + Send + Sync>;

pub struct Updater<N = Web> {
    current: String,
    trust: Trust,
    /// A DEV build or one made from source: it asks nobody and no release replaces it.
    dev: bool,
    platform: Option<Platform>,
    dir: PathBuf,
    net: N,
    saved: Mutex<Saved>,
    view: Mutex<View>,
    changed: Listener,
    /// What `download` fetched, until `install` takes it.
    ready: Mutex<Option<Files>>,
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
        Self::with(current, dev, Platform::current(), data_dir, Web, changed)
    }
}

impl<N: Net> Updater<N> {
    fn with(current: String, dev: bool, platform: Option<Platform>, data_dir: &Path, net: N, changed: Listener) -> Self {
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
        if let Some(failed) = confirm::failed_update(&self.trust.bundle_id) {
            // A later version runs by now: the old failure is of no interest.
            if app_update::is_newer(&failed.version, &self.current) {
                self.show(|v| v.rolled_back = Some(failed.version));
            } else {
                confirm::clear_failed_update(&self.trust.bundle_id);
            }
        }
        if self.dev {
            return false;
        }
        let saved = self.saved();
        let waiting = self.known().filter(|_| saved.show_at_start);
        let found = match waiting {
            Some(_) => true,
            None => self.due(&saved) && matches!(self.ask_manifest().await.0, ManifestOutcome::Available(_)),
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

    /// "Check for updates": always asks, and asks GitHub's release list once if the manifest
    /// cannot be read.
    pub async fn check_now(&self) -> View {
        if self.dev {
            return self.show(|v| v.message = Some(Note::new(&msg!("update.devBuild"), false)));
        }
        let Some(_working) = self.start_working() else { return self.view() };
        self.show(|v| {
            v.status = Status::Checking;
            v.message = None;
        });
        let (mut outcome, mut busy) = self.ask_manifest().await;
        if outcome == ManifestOutcome::CouldNotCheck {
            let (fallback, fallback_busy) = self.ask_fallback_manifest().await;
            outcome = fallback;
            busy |= fallback_busy;
        }
        self.show(|v| match &outcome {
            ManifestOutcome::Available(offer) => {
                v.status = Status::Available;
                v.update = Some(offer.into());
            }
            ManifestOutcome::UpToDate => {
                v.status = Status::UpToDate;
                v.update = None;
            }
            ManifestOutcome::CouldNotCheck if busy => v.status = Status::Busy,
            ManifestOutcome::CouldNotCheck => v.status = Status::CouldNotCheck,
        })
    }

    async fn ask_manifest(&self) -> (ManifestOutcome, bool) {
        self.save(|s| s.last_attempt = Some(now_secs()));
        let saved = self.saved();
        let etag = saved.etag.filter(|_| saved.entry.is_some());
        match self.net.get(MANIFEST_URL, MANIFEST_MAX_BYTES, etag.as_deref()).await {
            // "Not changed" says nothing about this copy: an update put off is still one.
            Ok(Fetched::NotModified) => {
                let outcome = self.read(&saved.entry.unwrap_or_default().to_string());
                if outcome == ManifestOutcome::CouldNotCheck {
                    // What was kept cannot be read any more: ask for all of it next time.
                    self.save(|s| s.etag = None);
                } else {
                    self.save(|s| s.last_success = Some(now_secs()));
                }
                (outcome, false)
            }
            Ok(Fetched::Text { body, etag }) => {
                let outcome = self.read(&body);
                if outcome != ManifestOutcome::CouldNotCheck
                    && let Some(entry) = own_entry(&body)
                {
                    self.succeeded(entry, etag);
                }
                (outcome, false)
            }
            Err(e) => {
                eprintln!("the update check failed: {e}");
                (ManifestOutcome::CouldNotCheck, is_busy_error(&e))
            }
        }
    }

    /// CDN copy of the manifest, after a failed primary and only for a person who asked (D73).
    /// Never sends or saves the primary's ETag.
    async fn ask_fallback_manifest(&self) -> (ManifestOutcome, bool) {
        match self.net.get(MANIFEST_FALLBACK_URL, MANIFEST_MAX_BYTES, None).await {
            Ok(Fetched::Text { body, .. }) => {
                let outcome = self.read(&body);
                if outcome != ManifestOutcome::CouldNotCheck
                    && let Some(entry) = own_entry(&body)
                {
                    self.succeeded(entry, None);
                }
                (outcome, false)
            }
            Ok(Fetched::NotModified) => (ManifestOutcome::CouldNotCheck, false),
            Err(e) => {
                eprintln!("the fallback update check failed: {e}");
                (ManifestOutcome::CouldNotCheck, is_busy_error(&e))
            }
        }
    }

    fn succeeded(&self, entry: Value, etag: Option<String>) {
        self.save(|s| {
            s.last_success = Some(now_secs());
            s.entry = Some(entry);
            s.etag = etag;
        });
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
        confirm::clear_failed_update(&self.trust.bundle_id);
        self.show(|v| v.rolled_back = None)
    }

    /// "Install", first step: downloads the update and checks it. Nothing is installed or opened.
    /// False when there is nothing to install (the interface then shows why).
    pub async fn download(&self) -> bool {
        let Some(offer) = self.known() else { return false };
        let Some(_working) = self.start_working() else { return false };
        self.save(|s| s.show_at_start = false);
        self.show(|v| {
            v.message = None;
            v.progress = Some(0);
        });
        let (ready, why) = match self.fetch(&offer).await {
            Ok(files) => (Some(files), None),
            Err(why) => (None, Some(Note::new(&why, true))),
        };
        let done = ready.is_some();
        self.keep(ready);
        self.show(|v| {
            v.progress = None;
            v.message = why;
        });
        done
    }

    fn keep(&self, files: Option<Files>) -> Option<Files> {
        std::mem::replace(&mut *self.ready.lock().unwrap_or_else(|e| e.into_inner()), files)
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
        let files = self.keep(None)?;
        self.show(|v| v.progress = Some(100));
        let trust = self.trust.clone();
        // Hashing, mounting and copying the disk image: not on the async threads.
        let how = tokio::task::spawn_blocking(move || {
            // The question may have stood open for a while since the download was checked.
            if !checksum_matches(&files.installer, &files.sha256) {
                return Err(msg!("common.appUpdate.damaged"));
            }
            // macOS: ks-utility replaces the app in place; Windows: it opens the installer. The
            // person asked for this version, also when it was rolled back before.
            app_update::install::install_retrying(&files.installer, APP_NAME, files.sums.as_bytes(), Some(&files.signature), &trust, true)
                .map_err(|e| why_not(&e))
        })
        .await
        .unwrap_or_else(|e| Err(msg!("common.appUpdate.installFailed", detail = e)));
        match how {
            Ok(how) => {
                let (note, after) = handed(how);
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

    /// The release's signed checksums first; the installer only when they vouch for it.
    async fn fetch(&self, offer: &Offer) -> Result<Files, Msg> {
        let failed = |e: String| msg!("common.appUpdate.downloadFailed", detail = e);
        let repo = repo();
        let sums = self.small(&offer.sums_url(&repo)).await.map_err(failed)?;
        let signature = self.small(&offer.sums_sig_url(&repo)).await.map_err(failed)?;
        let keys: Vec<&str> = self.trust.public_keys.iter().map(String::as_str).collect();
        let sha256 = vouched_checksum(offer, &sums, &signature, &keys).ok_or_else(|| msg!("common.appUpdate.refused"))?;

        let dir = self.dir.join("app-update");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).map_err(|e| failed(e.to_string()))?;
        let installer = dir.join(&offer.asset);
        let shown = |percent| {
            if self.view().progress != Some(percent) {
                self.show(|v| v.progress = Some(percent));
            }
        };
        self.net.save(&offer.asset_url(&repo), &installer, shown).await.map_err(failed)?;
        let (file, want) = (installer.clone(), sha256.clone());
        if !tokio::task::spawn_blocking(move || checksum_matches(&file, &want)).await.unwrap_or(false) {
            let _ = std::fs::remove_file(&installer);
            return Err(msg!("common.appUpdate.damaged"));
        }
        Ok(Files { installer, sha256, sums, signature })
    }

    async fn small(&self, url: &str) -> Result<String, String> {
        match self.net.get(url, MAX_SUMS_BYTES, None).await? {
            Fetched::Text { body, .. } => Ok(body),
            Fetched::NotModified => Err("HTTP 304".into()),
        }
    }
}

fn checksum_matches(file: &Path, want: &str) -> bool {
    ks_utility::sha256::sha256_file(file).is_ok_and(|got| ks_utility::sha256::sha256_matches(&got, want))
}

fn percent(received: u64, total: Option<u64>) -> u8 {
    total.filter(|t| *t > 0).map_or(0, |t| (u128::from(received) * 100 / u128::from(t)).min(100) as u8)
}

/// The checksum the release's signed list gives for the offered file; `None` when the signature
/// is not ours, the file is not listed, or the manifest named another file. Then nothing is
/// downloaded.
fn vouched_checksum(offer: &Offer, sums: &str, sig: &str, keys: &[&str]) -> Option<String> {
    if signature::check(sums.as_bytes(), sig, keys) != signature::Check::Valid {
        return None;
    }
    signature::checksum(sums.as_bytes(), &offer.asset).filter(|c| offer.sha256.as_ref().is_none_or(|s| s == c))
}

/// What the interface says once the update was handed over, and how long the app stays to say it.
/// It then saves and quits as with Quit, so the new version can replace it: on Windows at once (the
/// installer's script waits for the app to end), on macOS after the time ks-utility names.
fn handed(how: Installation) -> (Msg, Duration) {
    use app_update::install::{INSTALL_QUIT_AFTER, MAC_QUIT_AFTER, Opened};
    match how {
        Installation::Installing => (msg!("common.appUpdate.installing", app = APP_NAME), INSTALL_QUIT_AFTER),
        Installation::Handed { how: Opened::Mac, .. } => (msg!("common.appUpdate.openedMacCloses", app = APP_NAME), MAC_QUIT_AFTER),
        Installation::Handed { how: Opened::Windows, .. } => (msg!("common.appUpdate.openedWindows"), Duration::ZERO),
    }
}

fn why_not(e: &InstallError) -> Msg {
    match e {
        InstallError::Refused(_) => msg!("common.appUpdate.refused"),
        InstallError::Io(e) => msg!("common.appUpdate.installFailed", detail = e),
    }
}

/// This app's part of the manifest, alone and in the same form.
fn own_entry(body: &str) -> Option<Value> {
    let root: Value = serde_json::from_str(body).ok()?;
    Some(json!({ "schema": root.get("schema")?, "apps": { APP: root.get("apps")?.get(APP)? } }))
}

/// GitHub's newest release for `platform`, in the manifest's form (it has no summary).
#[cfg(test)]
fn entry_from_releases(list: &str, repo: &Repo, platform: Platform) -> Option<Value> {
    let found = app_update::parse_releases(list, repo, platform)?;
    let asset = app_update::pick_asset(&found.release.assets, platform, repo)?;
    let file = json!({ "version": found.release.version, "tag": found.tag, "asset": asset.name, "sha256": asset.sha256, "summary": [] });
    Some(json!({ "schema": 1, "apps": { APP: { PART: { manifest::platform_key(platform)?: file } } } }))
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
