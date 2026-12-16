//! App updates (specs/plan.md, 6): asks GitHub for the newest release of this app, and
//! when it is newer than the running copy, downloads its installer for this system, checks
//! it against the SHA-256 GitHub lists for the file, and opens it. This is the app's one
//! network request: on the button, and once a day while "Check for updates automatically"
//! is on (the interface decides when; `due` says whether a day has passed).
//!
//! macOS: a signed release replaces the app in place. The release's `SHA256SUMS` and its
//! signature go to `ks_utility::app_update::install::install_retrying`, which checks them, the
//! app in the image and its version, and swaps the app once it has quit (FG-026). Windows, and a
//! release without `SHA256SUMS`, open the installer as before.
//!
//! The decisions (versions, the daily schedule, reading the release, which file, the
//! checksum rule) are the suite's shared ones from `ks_utility::app_update`
//! (ks-utility `specs/app-update.md`); this file does the request, download and opening.
//!
//! Each platform has its own version (`mac-vX.Y.Z`, `windows-vX.Y.Z`; a plain `vX.Y.Z`
//! releases both), and a platform release is not marked latest, so the release list is read
//! and the newest release for this platform is taken (KS-Suite specs/versioning-signing.md,
//! "Platform tags").

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures_util::StreamExt;
use ks_utility::app_update::install::{self, InstallError, Installation, Opened, Refusal, Trust};
use ks_utility::app_update::signature::{SIGNATURE_NAME, SUMS_NAME};
use ks_utility::app_update::{self, Asset, Outcome, Platform, Release, Repo};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;

use crate::msg;
use crate::msg::Msg;

pub const REPO: &str = "kslabs-apps/agni-forge";
/// The macOS bundle identifier an update must carry (`tauri.conf.json`). The DEV variant never
/// gets this far: it has no update to install.
const BUNDLE_ID: &str = "com.ks.forge";
/// The app's name, as the downloader in the update's quarantine mark (macOS).
const APP_NAME: &str = "Agni Forge";
const STATE_FILE: &str = "app-update.json";
const TIMEOUT: Duration = Duration::from_secs(30);

/// A newer release, with the files to take from it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Found {
    version: String,
    installer: Asset,
    /// The release's `SHA256SUMS` and `SHA256SUMS.sig`, when it has them.
    sums: Option<Asset>,
    signature: Option<Asset>,
}

impl Found {
    fn new(version: String, installer: Asset, release: &Release) -> Self {
        let file = |name: &str| release.find(|n| n == name).cloned();
        Self { version, installer, sums: file(SUMS_NAME), signature: file(SIGNATURE_NAME) }
    }
}

/// The downloaded files of an update, each with the SHA-256 GitHub lists for it.
#[derive(Debug)]
struct Files {
    installer: PathBuf,
    sha256: String,
    /// The release's checksums and, when it has one, their signature. `None`: the system's own
    /// installer takes the file.
    signed: Option<(Vec<u8>, Option<String>)>,
}

/// What the interface's update store reads (ks-utility `CheckResult`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "result")]
pub enum Check {
    UpToDate { version: String },
    Available { update: Info },
    NoInstaller { version: String },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Info {
    pub version: String,
    pub size: u64,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct State {
    last_check: u64,
}

pub struct Updater {
    current: String,
    /// The DEV variant (identifier `com.ks.forge.dev`): it never offers a production release;
    /// new DEV builds come from the release workflow's rehearsals.
    dev: bool,
    dir: PathBuf,
    found: Mutex<Option<Found>>,
    /// What `download` fetched, with its version, until `install` takes it.
    ready: Mutex<Option<(Files, String)>>,
    busy: AtomicBool,
}

impl Updater {
    pub fn new(current: String, data_dir: &Path, dev: bool) -> Self {
        Self { current, dev, dir: data_dir.to_path_buf(), found: Mutex::new(None), ready: Mutex::new(None), busy: AtomicBool::new(false) }
    }

    /// A tagged build, and no check in the last day. Never for the DEV variant.
    pub fn due(&self) -> bool {
        if self.dev {
            return false;
        }
        let last = std::fs::read(self.dir.join(STATE_FILE))
            .ok()
            .and_then(|b| serde_json::from_slice::<State>(&b).ok())
            .filter(|s| s.last_check > 0)
            .map(|s| UNIX_EPOCH + Duration::from_secs(s.last_check));
        app_update::check_due(true, &self.current, last, SystemTime::now())
    }

    fn client() -> Result<reqwest::Client, String> {
        reqwest::Client::builder().timeout(TIMEOUT).build().map_err(|e| e.to_string())
    }

    pub async fn check(&self) -> Result<Check, Msg> {
        if self.dev {
            return Err(msg!("update.devBuild"));
        }
        let repo = repo();
        let platform = Platform::current().ok_or_else(|| msg!("common.appUpdate.unreadable"))?;
        let json = fetch_text(&repo.releases_api_url(), &repo).await.map_err(|e| msg!("common.appUpdate.checkFailed", detail = e))?;
        let _ = std::fs::create_dir_all(&self.dir);
        if let Ok(data) = serde_json::to_vec(&State { last_check: now_secs() }) {
            let _ = ks_utility::atomic::write_atomic(&self.dir.join(STATE_FILE), &data);
        }
        let release = app_update::parse_releases(&json, &repo, platform).ok_or_else(|| msg!("common.appUpdate.unreadable"))?.release;
        let asset = app_update::pick_asset(&release.assets, platform, &repo);
        let (found, check) = match app_update::decide(&release, &self.current, asset) {
            Outcome::UpToDate { .. } => (None, Check::UpToDate { version: self.current.clone() }),
            Outcome::NoInstaller { version } => (None, Check::NoInstaller { version }),
            Outcome::Available { version, asset } => {
                let info = Info { version: version.clone(), size: asset.size };
                (Some(Found::new(version, asset, &release)), Check::Available { update: info })
            }
        };
        if let Ok(mut f) = self.found.lock() {
            *f = found;
        }
        Ok(check)
    }

    /// Downloads the update found by the last check and checks it. Nothing is installed or opened:
    /// the interface asks first when a command is still running (FG-028), and then calls `install`.
    pub async fn download(&self) -> Result<(), Msg> {
        let found = self.found.lock().ok().and_then(|f| f.clone()).ok_or_else(|| msg!("common.appUpdate.none"))?;
        if self.busy.swap(true, Ordering::SeqCst) {
            return Err(msg!("common.appUpdate.busy"));
        }
        let files = fetch_files(&found, &self.dir.join("app-update")).await;
        if let Ok(mut ready) = self.ready.lock() {
            *ready = None;
        }
        let r = files.map(|files| {
            if let Ok(mut ready) = self.ready.lock() {
                *ready = Some((files, found.version));
            }
        });
        self.busy.store(false, Ordering::SeqCst);
        r
    }

    /// Installs or opens what `download` fetched. Returns ks-utility's `Opened` word for the
    /// interface (`opened_from`), which then quits the app, or keeps it open when the update was
    /// refused. `retry` installs a file that was put back before because it did not start.
    ///
    /// From here on the update cannot be called off: ks-utility's swap script runs already and
    /// installs at the next quit within its waiting time. So every question comes before this.
    pub async fn install(&self, retry: bool) -> Result<&'static str, Msg> {
        if self.busy.swap(true, Ordering::SeqCst) {
            return Err(msg!("common.appUpdate.busy"));
        }
        let ready = self.ready.lock().ok().and_then(|mut r| r.take());
        let r = match ready {
            Some((files, version)) => install_files(files, version, Trust::suite(BUNDLE_ID, &self.current), retry).await,
            None => Err(msg!("common.appUpdate.none")),
        };
        self.busy.store(false, Ordering::SeqCst);
        r
    }
}

async fn install_files(files: Files, version: String, trust: Trust, retry: bool) -> Result<&'static str, Msg> {
    // Hashing, mounting and copying the disk image: not on the async threads.
    tokio::task::spawn_blocking(move || match &files.signed {
        Some((sums, signature)) => {
            opened_from(install::install_retrying(&files.installer, APP_NAME, sums, signature.as_deref(), &trust, retry), &version)
        }
        None => {
            // The question may have stood open for a while since the download was checked.
            if !ks_utility::sha256::sha256_file(&files.installer).is_ok_and(|got| ks_utility::sha256::sha256_matches(&got, &files.sha256)) {
                return Err(msg!("common.appUpdate.damaged"));
            }
            // ks-utility marks the file as downloaded from the internet (quarantine on macOS, the
            // internet zone on Windows) and opens it.
            install::open(&files.installer, APP_NAME).map(opened_word).map_err(|e| msg!("common.appUpdate.openFailed", detail = e))
        }
    })
    .await
    .map_err(|e| msg!("common.appUpdate.installFailed", detail = e))?
}

/// ks-utility's update store (TypeScript) says the same words: "macos-closes" shows
/// `openedMacCloses`.
fn opened_word(opened: Opened) -> &'static str {
    match opened {
        Opened::Windows => "windows",
        Opened::Mac => "macos-closes",
    }
}

/// What the signed install answered, for the interface. A refusal is a result ("refused"): nothing
/// was changed and the app stays open. A file that was put back before has its own message, with
/// a button to try it again.
fn opened_from(result: Result<Installation, InstallError>, version: &str) -> Result<&'static str, Msg> {
    match result {
        Ok(Installation::Installing) => Ok("installing"),
        Ok(Installation::Handed { how, .. }) => Ok(opened_word(how)),
        Err(InstallError::Refused(Refusal::PreviouslyFailed)) => Err(msg!("update.previouslyFailed", version = version)),
        Err(InstallError::Refused(_)) => Ok("refused"),
        Err(InstallError::Io(e)) => Err(msg!("common.appUpdate.installFailed", detail = e)),
    }
}

/// Downloads the update's files into `dir`, emptied first. A file the release lists but that
/// cannot be fetched is an error, never a reason to go on without the signature.
async fn fetch_files(found: &Found, dir: &Path) -> Result<Files, Msg> {
    let failed = |e: std::io::Error| msg!("common.appUpdate.downloadFailed", detail = e);
    let _ = std::fs::remove_dir_all(dir);
    std::fs::create_dir_all(dir).map_err(failed)?;
    let installer = fetch(&found.installer, dir).await?;
    let mut signed = None;
    if cfg!(target_os = "macos")
        && let Some(sums) = &found.sums
    {
        let sums = std::fs::read(fetch(sums, dir).await?).map_err(failed)?;
        let signature = match &found.signature {
            Some(s) => Some(String::from_utf8_lossy(&std::fs::read(fetch(s, dir).await?).map_err(failed)?).into_owned()),
            None => None,
        };
        signed = Some((sums, signature));
    }
    Ok(Files { installer, sha256: found.installer.sha256.clone(), signed })
}

/// Downloads `asset` into `dir` under its own name; a file with another SHA-256 is deleted.
async fn fetch(asset: &Asset, dir: &Path) -> Result<PathBuf, Msg> {
    let file = dir.join(&asset.name);
    download(&asset.url, &file, asset.size).await.map_err(|e| msg!("common.appUpdate.downloadFailed", detail = e))?;
    let f2 = file.clone();
    let got = tokio::task::spawn_blocking(move || ks_utility::sha256::sha256_file(&f2))
        .await
        .map_err(|e| msg!("common.appUpdate.downloadFailed", detail = e))?
        .map_err(|e| msg!("common.appUpdate.downloadFailed", detail = e))?;
    if !ks_utility::sha256::sha256_matches(&got, &asset.sha256) {
        let _ = std::fs::remove_file(&file);
        return Err(msg!("common.appUpdate.damaged"));
    }
    Ok(file)
}

async fn fetch_text(url: &str, repo: &Repo) -> Result<String, String> {
    let client = Updater::client()?;
    let mut req = client.get(url);
    for (k, v) in repo.request_headers() {
        req = req.header(k, v);
    }
    let resp = req.send().await.map_err(|e| e.without_url().to_string())?;
    if resp.status() != reqwest::StatusCode::OK {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let mut body = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.without_url().to_string())?;
        if body.len() + chunk.len() > app_update::MAX_RESPONSE_BYTES {
            return Err("response too large".into());
        }
        body.extend_from_slice(&chunk);
    }
    String::from_utf8(body).map_err(|e| e.to_string())
}

async fn download(url: &str, to: &Path, size: u64) -> Result<(), String> {
    let client = reqwest::Client::builder().build().map_err(|e| e.to_string())?;
    let resp = client.get(url).header("User-Agent", "ks-forge").send().await.map_err(|e| e.without_url().to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let mut out = tokio::fs::File::create(to).await.map_err(|e| e.to_string())?;
    let mut stream = resp.bytes_stream();
    let mut n: u64 = 0;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.without_url().to_string())?;
        n += chunk.len() as u64;
        if n > size {
            return Err("larger than the release lists".into());
        }
        out.write_all(&chunk).await.map_err(|e| e.to_string())?;
    }
    out.flush().await.map_err(|e| e.to_string())?;
    if n != size {
        return Err("incomplete".into());
    }
    Ok(())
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

    // issue: FG-028
    #[test]
    fn only_a_download_can_be_installed_and_a_changed_file_is_never_opened() {
        let dir = std::env::temp_dir().join(format!("ksforge-ready-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let updater = Updater::new("0.5.0".into(), &dir, false);
        assert_eq!(rt.block_on(updater.install(false)), Err(msg!("common.appUpdate.none")), "nothing downloaded");
        assert_eq!(rt.block_on(updater.download()), Err(msg!("common.appUpdate.none")), "nothing found");
        // Changed after the download was checked, while the question stood open.
        let installer = dir.join("ks-forge-v0.6.0.txt");
        std::fs::write(&installer, b"other").unwrap();
        *updater.ready.lock().unwrap() = Some((Files { installer, sha256: "a".repeat(64), signed: None }, "0.6.0".into()));
        assert_eq!(rt.block_on(updater.install(false)), Err(msg!("common.appUpdate.damaged")));
        assert_eq!(rt.block_on(updater.install(false)), Err(msg!("common.appUpdate.none")), "taken once");
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn release_json(names: &[&str]) -> String {
        let assets: Vec<String> = names
            .iter()
            .map(|n| {
                format!(
                    r#"{{"name":"{n}","size":10,"browser_download_url":"https://github.com/{REPO}/releases/download/v0.2.0/{n}","digest":"sha256:{}"}}"#,
                    "a".repeat(64)
                )
            })
            .collect();
        format!(r#"{{"tag_name":"v0.2.0","assets":[{}]}}"#, assets.join(","))
    }

    #[test]
    fn our_release_files_match_the_shared_rules() {
        let repo = repo();
        let json = release_json(&["ks-forge-v0.2.0-macos-arm64.dmg", "ks-forge-v0.2.0-windows-x64-setup.exe"]);
        let r = app_update::parse_release(&json, &repo).expect("readable");
        let mac = app_update::pick_asset(&r.assets, Platform::MacosArm64, &repo).expect("mac file");
        assert_eq!(mac.name, "ks-forge-v0.2.0-macos-arm64.dmg");
        let win = app_update::pick_asset(&r.assets, Platform::WindowsX64, &repo).expect("windows file");
        assert_eq!(win.name, "ks-forge-v0.2.0-windows-x64-setup.exe");
    }

    fn entry(tag: &str, names: &[&str]) -> String {
        let assets: Vec<String> = names
            .iter()
            .map(|n| format!(r#"{{"name":"{n}","size":10,"browser_download_url":"https://github.com/{REPO}/releases/download/{tag}/{n}","digest":"sha256:{}"}}"#, "b".repeat(64)))
            .collect();
        format!(r#"{{"tag_name":"{tag}","draft":false,"prerelease":false,"assets":[{}]}}"#, assets.join(","))
    }

    #[test]
    fn each_platform_takes_its_own_newest_release_from_the_list() {
        let repo = repo();
        let list = format!(
            "[{},{},{}]",
            entry("windows-v0.4.0", &["ks-forge-v0.4.0-windows-x64-setup.exe"]),
            entry("mac-v0.3.0", &["ks-forge-v0.3.0-macos-arm64.dmg"]),
            entry("v0.2.0", &["ks-forge-v0.2.0-macos-arm64.dmg", "ks-forge-v0.2.0-windows-x64-setup.exe"])
        );
        let mac = app_update::parse_releases(&list, &repo, Platform::MacosArm64).unwrap();
        assert_eq!((mac.tag.as_str(), mac.release.version.as_str()), ("mac-v0.3.0", "0.3.0"));
        let win = app_update::parse_releases(&list, &repo, Platform::WindowsX64).unwrap();
        assert_eq!((win.tag.as_str(), win.release.version.as_str()), ("windows-v0.4.0", "0.4.0"));
        let asset = app_update::pick_asset(&mac.release.assets, Platform::MacosArm64, &repo).unwrap();
        assert_eq!(asset.name, "ks-forge-v0.3.0-macos-arm64.dmg");
    }

    #[test]
    fn the_daily_check_skips_development_builds() {
        let dir = std::env::temp_dir().join(format!("ksforge-upd-{}", std::process::id()));
        assert!(!Updater::new("0.0.0".into(), &dir, false).due());
        assert!(Updater::new("0.1.0".into(), &dir, false).due());
        assert!(!Updater::new("0.1.0".into(), &dir, true).due(), "DEV builds never check");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
