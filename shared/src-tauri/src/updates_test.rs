// Tests of updates.rs (included in its `tests` module; the suite check reads the issue markers in
// `*_test.rs`). Bundles, disk images, the "release" and the signing key are made in a temporary
// folder; no installed app, no real release and no real key is touched, and no window opens.
use std::collections::{HashMap, VecDeque};

use ks_utility::app_update::engine::{DownloadResult, NetError, Page};
use ks_utility::app_update::install::{Installation, Opened, Refusal, Why};
use ks_utility::app_update::manifest::MANIFEST_URL;
use ks_utility::app_update::signature::SUITE_PUBLIC_KEYS;

const DAY: u64 = 24 * 60 * 60;
const MAC: Platform = Platform::MacosArm64;

/// Answers with what the test gave, in order, and notes each request; after that with the files of
/// its release, by name. A test without either panics at a request too many.
#[derive(Default)]
struct Fake {
    answers: Mutex<VecDeque<Result<Page, NetError>>>,
    files: Mutex<HashMap<String, Vec<u8>>>,
    asked: Mutex<Vec<(String, Option<String>)>>,
}

impl Fake {
    fn file(&self, url: &str) -> Result<Vec<u8>, NetError> {
        let files = self.files.lock().unwrap();
        assert!(!files.is_empty(), "a request too many: {url}");
        files
            .get(url.rsplit('/').next().unwrap())
            .cloned()
            .ok_or_else(|| NetError::Http { status: 404, retry_after: None, detail: String::new() })
    }

    fn answer(&self, a: Result<Page, NetError>) {
        self.answers.lock().unwrap().push_back(a);
    }

    fn urls(&self) -> Vec<String> {
        self.asked.lock().unwrap().iter().map(|a| a.0.clone()).collect()
    }
}

impl UpdateNet for Fake {
    fn page(
        &self,
        url: &str,
        headers: &[(&str, &str)],
        _max: usize,
        _progress: &Progress,
    ) -> Result<Page, NetError> {
        let etag = headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("if-none-match")).map(|(_, v)| (*v).to_owned());
        self.asked.lock().unwrap().push((url.to_owned(), etag));
        let next = self.answers.lock().unwrap().pop_front();
        next.unwrap_or_else(|| Ok(Page::ok(self.file(url)?)))
    }

    fn download(
        &self,
        url: &str,
        part: &Path,
        resume_from: u64,
        _max: u64,
        progress: &Progress,
    ) -> Result<DownloadResult, NetError> {
        self.asked.lock().unwrap().push((url.to_owned(), None));
        let data = self.file(url)?;
        if resume_from > 0 && (resume_from as usize) <= data.len() {
            use std::io::Write;
            let mut f = std::fs::OpenOptions::new().create(true).append(true).open(part).unwrap();
            f.write_all(&data[resume_from as usize..]).unwrap();
        } else {
            std::fs::write(part, &data).unwrap();
        }
        progress.set_percent(100);
        Ok(DownloadResult { bytes: data.len() as u64, resumed: resume_from > 0, restarted: false })
    }
}

struct Folder(PathBuf);

impl Folder {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("ksforge-updates-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir.canonicalize().unwrap())
    }

    fn write(&self, saved: &Saved) {
        std::fs::write(self.0.join(STATE_FILE), serde_json::to_vec(saved).unwrap()).unwrap();
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn updater_at(version: &str, dev: bool, folder: &Folder, net: &Arc<Fake>) -> Updater<Fake> {
    Updater::with(version.into(), dev, Some(MAC), &folder.0, Arc::clone(net), Box::new(|_| {}))
}

fn updater(folder: &Folder, net: &Arc<Fake>) -> Updater<Fake> {
    updater_at("0.6.1", false, folder, net)
}

fn text(body: String) -> Result<Page, NetError> {
    Ok(Page { status: 200, body: body.into_bytes(), etag: Some("\"one\"".into()), retry_after: None, unchanged: false })
}

fn own_entry(body: &str) -> Option<Value> {
    let root: Value = serde_json::from_str(body).ok()?;
    Some(json!({ "schema": root.get("schema")?, "apps": { APP: root.get("apps")?.get(APP)? } }))
}

fn manifest_with(version: &str, tag: &str, asset: &str, sha256: &str) -> String {
    let file = json!({ "version": version, "tag": tag, "asset": asset, "sha256": sha256 });
    json!({ "schema": 1, "generated": "2026-12-19T00:00:00Z", "apps": {
        "jaiplayer": { "app": {} },
        APP: { "app": { "macos": file }, "summary": ["Faster", "Calmer"] },
    } })
    .to_string()
}

fn manifest_of(version: &str) -> String {
    manifest_with(version, &format!("v{version}"), &format!("ks-forge-v{version}-macos-arm64.dmg"), &"a".repeat(64))
}

fn run<F: std::future::Future>(f: F) -> F::Output {
    tauri::async_runtime::block_on(f)
}

fn message(u: &Updater<Fake>) -> (String, bool) {
    let m = u.view().message.expect("a message");
    (m.key, m.failure)
}

#[test]
fn switched_off_nothing_is_asked_at_all() {
    let (folder, net) = (Folder::new("off"), Arc::<Fake>::default());
    assert!(!updater(&folder, &net).view().automatic, "off until the person turns it on");
    for _ in 0..3 {
        assert!(!run(updater(&folder, &net).opened()));
    }
    assert!(net.urls().is_empty());
}

#[test]
fn the_daily_check_of_older_versions_is_not_carried_over() {
    let (folder, net) = (Folder::new("old"), Arc::<Fake>::default());
    std::fs::write(folder.0.join(STATE_FILE), r#"{"lastCheck":1}"#).unwrap();
    let u = updater(&folder, &net);
    assert!(!u.view().automatic);
    assert!(!run(u.opened()));
    assert!(net.urls().is_empty());
}

#[test]
fn switched_on_one_start_asks_once_and_the_next_not_at_all() {
    let (folder, net) = (Folder::new("on"), Arc::<Fake>::default());
    updater(&folder, &net).set_automatic(true);
    net.answer(text(manifest_of("0.7.0")));
    let u = updater(&folder, &net);
    assert!(u.view().automatic, "the choice is kept");
    assert!(run(u.opened()), "the pop-up opens");
    assert!(!run(u.opened()), "in one window only");
    assert_eq!(u.view().update, Some(News { version: "0.7.0".into(), summary: vec!["Faster".into(), "Calmer".into()] }));
    assert_eq!(net.urls(), [MANIFEST_URL]);
    // Not due: no request, no pop-up, and Settings still shows the update.
    let next = updater(&folder, &net);
    assert!(!run(next.opened()));
    assert_eq!(next.view().update.unwrap().version, "0.7.0");
    assert_eq!(net.urls().len(), 1);
}

#[test]
fn a_check_waits_three_days_after_a_success_and_one_after_a_failure() {
    let (folder, net) = (Folder::new("due"), Arc::<Fake>::default());
    let due = |success: Option<u64>, attempt: Option<u64>| {
        let ago = |s: Option<u64>| s.map(|s| now_secs() - s);
        let saved = Saved { automatic: true, last_success: ago(success), last_attempt: ago(attempt), ..Saved::default() };
        updater(&folder, &net).due(&saved)
    };
    assert!(due(None, None));
    assert!(!due(Some(3 * DAY - 60), Some(3 * DAY - 60)));
    assert!(due(Some(3 * DAY + 60), Some(3 * DAY + 60)));
    assert!(!due(Some(9 * DAY), Some(DAY - 60)), "a failure is not tried again at the next start");
    assert!(due(Some(9 * DAY), Some(DAY + 60)));
}

#[test]
fn a_failed_automatic_check_is_quiet_saves_the_attempt_and_asks_nobody_else() {
    let (folder, net) = (Folder::new("failed"), Arc::<Fake>::default());
    let u = updater(&folder, &net);
    u.set_automatic(true);
    net.answer(Err(NetError::Io("offline".into())));
    assert!(!run(u.opened()));
    assert_eq!(net.urls(), [MANIFEST_URL], "fallback is asked only for a person who pressed the button");
    let saved = u.saved();
    assert!(saved.last_attempt.is_some() && saved.last_success.is_none());
    assert_eq!((u.view().status, u.view().message), (Status::Idle, None));
    assert!(!run(updater(&folder, &net).opened()), "not at the next start");
    assert_eq!(net.urls().len(), 1);
}

#[test]
fn an_unchanged_manifest_still_offers_the_update_that_was_put_off() {
    let (folder, net) = (Folder::new("etag"), Arc::<Fake>::default());
    let u = updater(&folder, &net);
    net.answer(text(manifest_of("0.7.0")));
    assert_eq!(run(u.check_now()).status, Status::Available);
    u.not_now();
    net.answer(Ok(Page::not_modified(Some("\"one\"".into()))));
    assert_eq!(run(u.check_now()).status, Status::Available);
    let asked = net.asked.lock().unwrap().clone();
    assert_eq!((asked[0].1.as_deref(), asked[1].1.as_deref()), (None, Some("\"one\"")));
    // After upgrading to the offered version, `engine::check` drops the stale ETag and reads a
    // fresh manifest as up to date.
    net.answer(text(manifest_of("0.7.0")));
    let newer = updater_at("0.7.0", false, &folder, &net);
    assert_eq!(newer.view().update, None);
    let seen = run(newer.check_now());
    assert_eq!((seen.status, seen.update), (Status::UpToDate, None));
    assert_eq!(net.asked.lock().unwrap()[2].1, None);
}

#[test]
fn a_press_ignores_the_timers_and_falls_back_to_cdn_once_without_etag() {
    let (folder, net) = (Folder::new("manual"), Arc::<Fake>::default());
    folder.write(&Saved { last_success: Some(now_secs()), last_attempt: Some(now_secs()), etag: Some("\"old\"".into()), entry: Some(json!({})), ..Saved::default() });
    let u = updater(&folder, &net);
    net.answer(Err(NetError::Http { status: 503, retry_after: None, detail: String::new() }));
    net.answer(text(manifest_of("0.7.1")));
    let seen = run(u.check_now());
    assert_eq!((seen.status, seen.update.unwrap().version.as_str()), (Status::Available, "0.7.1"));
    assert_eq!(net.urls(), [MANIFEST_URL.to_owned(), MANIFEST_FALLBACK_URL.to_owned()]);
    assert_eq!(net.asked.lock().unwrap()[1].1, None, "never send primary ETag to fallback");
    assert_eq!(u.saved().etag, None, "never save fallback ETag");
    assert_eq!(u.notes_url(), Some(format!("https://github.com/{REPO}/releases/tag/v0.7.1")));
    net.answer(Err(NetError::Io("offline".into())));
    net.answer(Err(NetError::Io("offline".into())));
    let seen = run(u.check_now());
    assert_eq!(seen.status, Status::CouldNotCheck);
    assert!(seen.update.is_some(), "the update found before stays in Settings");
    assert_eq!(net.urls().len(), 4, "never more than two requests for one press");
    net.answer(Err(NetError::Http { status: 429, retry_after: None, detail: String::new() }));
    net.answer(Err(NetError::Http { status: 403, retry_after: None, detail: String::new() }));
    let seen = run(u.check_now());
    assert_eq!(seen.status, Status::Busy);
    assert_eq!(serde_json::to_value(seen.status).unwrap(), json!("busy"));
}

#[test]
fn entries_that_are_not_ours_or_not_newer_are_never_offered() {
    let (folder, net) = (Folder::new("bad"), Arc::<Fake>::default());
    let u = updater(&folder, &net);
    let dmg = "ks-forge-v0.7.0-macos-arm64.dmg";
    for (tag, asset) in [("v0.7.0/../x", dmg), ("v0.8.0", dmg), ("v0.7.0", "../a.dmg"), ("v0.7.0", "a%2f.dmg"), ("v0.7.0", "a?.dmg")] {
        net.answer(text(manifest_with("0.7.0", tag, asset, &"a".repeat(64))));
        net.answer(Err(NetError::Io("offline".into())));
        assert_eq!(run(u.check_now()).status, Status::CouldNotCheck, "{tag} {asset}");
        assert_eq!(u.saved().entry, None);
    }
    for version in ["0.6.1", "0.5.0"] {
        net.answer(text(manifest_of(version)));
        assert_eq!(run(u.check_now()).status, Status::UpToDate, "{version}");
    }
}

/// The window was in use: the pop-up comes at the next start, where it needs no request.
#[test]
fn a_pop_up_that_had_to_wait_comes_once_at_the_next_start() {
    let (folder, net) = (Folder::new("later"), Arc::<Fake>::default());
    let u = updater(&folder, &net);
    u.set_automatic(true);
    net.answer(text(manifest_of("0.7.0")));
    assert!(run(u.opened()));
    u.show_at_next_start();
    let next = updater(&folder, &net);
    assert!(run(next.opened()));
    assert!(!run(updater(&folder, &net).opened()), "shown once");
    next.show_at_next_start();
    next.set_automatic(false);
    assert!(!run(updater(&folder, &net).opened()), "switched off, it does not come by itself");
    assert_eq!(net.urls().len(), 1);
}

#[test]
fn a_dev_build_asks_nobody_and_says_so() {
    let (folder, net) = (Folder::new("dev"), Arc::<Fake>::default());
    let entry = own_entry(&manifest_of("9.0.0"));
    folder.write(&Saved { automatic: true, show_at_start: true, entry, ..Saved::default() });
    for (version, dev) in [("0.6.1", true), ("0.0.0", false), ("0.6.1-dev+abc1234", false)] {
        let u = updater_at(version, dev, &folder, &net);
        assert!(!run(u.opened()));
        let seen = run(u.check_now());
        assert_eq!(seen.message, Some(Note { key: "update.devBuild".into(), params: json!({}), failure: false }));
        assert_eq!(seen.update, None);
        assert!(!run(u.download()) && run(u.install()).is_none());
    }
    assert!(net.urls().is_empty());
}

// issue: FG-026
#[test]
fn a_release_that_is_not_signed_by_us_is_refused_before_the_download() {
    let (folder, net) = (Folder::new("refused"), Arc::<Fake>::default());
    folder.write(&Saved { entry: own_entry(&manifest_of("0.7.0")), ..Saved::default() });
    let u = updater(&folder, &net);
    net.answer(text(format!("{}  ks-forge-v0.7.0-macos-arm64.dmg\n", "a".repeat(64))));
    net.answer(text("bm90IG91cnM=".into()));
    assert!(!run(u.download()));
    let base = format!("https://github.com/{REPO}/releases/download/v0.7.0/");
    assert_eq!(net.urls(), [format!("{base}SHA256SUMS"), format!("{base}SHA256SUMS.sig")], "addresses the app builds itself, and no installer");
    assert_eq!(message(&u), ("common.appUpdate.refused".into(), true));
    // A list that cannot be fetched is a failed download, never an unchecked install.
    net.answer(Err(NetError::Http { status: 404, retry_after: None, detail: String::new() }));
    assert!(!run(u.download()));
    assert_eq!(message(&u), ("common.appUpdate.downloadFailed".into(), true));
    assert!(u.view().progress.is_none() && u.view().update.is_some(), "it can be tried again");
}

// issue: FG-028
#[test]
fn only_a_download_can_be_installed_and_a_changed_file_is_never_opened() {
    let (folder, net) = (Folder::new("ready"), Arc::<Fake>::default());
    let u = updater(&folder, &net);
    assert!(!run(u.download()), "nothing found");
    assert_eq!(run(u.install()), None, "nothing downloaded");
    assert_eq!(u.view().message, None);
    let installer = folder.0.join("ks-forge-v0.7.0.txt");
    let ready = Ready {
        verified: Verified { file: installer.clone(), sums: Vec::new(), signature: String::new() },
        expected_sha: "a".repeat(64),
    };
    // Changed after the download was checked, while the question stood open.
    std::fs::write(&installer, b"other").unwrap();
    u.keep(Some(ready.clone()));
    assert_eq!(run(u.install()), None);
    assert_eq!(message(&u), ("common.appUpdate.damaged".into(), true));
    assert!(u.keep(None).is_none(), "taken once");
    // The person keeps the app open: the download is given up.
    u.keep(Some(ready));
    u.keep_open();
    assert_eq!(message(&u), ("update.notInstalled".into(), true));
    assert_eq!(run(u.install()), None);
}

/// ks-utility's throwaway test key and its signature of the list.
// issue: FG-026
#[test]
fn only_the_signed_checksum_of_the_offered_file_counts() {
    const KEY: &str = "MCowBQYDK2VwAyEALD0hsMrYsmZD8d0wpiFzNCFuv8BlVozr3RPnNQP7QC4=";
    const SIG: &str = "/xe+LaYPr6pkZekh/Rsfs4M/84pNlAFguwHCigM7befRl4Lyh6iNLNbrEwS18eTbJjDgjRsZN4AYnsxcNa1fCw==";
    const SUM: &str = "6105d6cc76af400325e94d588ce511be5bfdbb73b437dc51eca43917d7a43e3d";
    let vouched = |offer: &Offer, sums: &str, sig: &str, keys: &[&str]| -> Option<String> {
        if signature::check(sums.as_bytes(), sig, keys) != signature::Check::Valid {
            return None;
        }
        signature::checksum(sums.as_bytes(), &offer.asset)
            .filter(|c| offer.sha256.as_ref().is_none_or(|s| s == c))
    };
    let signed = format!("{SUM}  player-v1.1.0-macos-arm64.dmg\n");
    let offer = |asset: &str, sha256: Option<&str>| Offer {
        version: "1.1.0".into(),
        tag: "v1.1.0".into(),
        asset: asset.into(),
        sha256: sha256.map(Into::into),
        summary: vec![],
    };
    let ours = "player-v1.1.0-macos-arm64.dmg";
    assert_eq!(vouched(&offer(ours, None), &signed, SIG, &[KEY]).as_deref(), Some(SUM));
    assert_eq!(vouched(&offer(ours, Some(SUM)), &signed, SIG, &[KEY]).as_deref(), Some(SUM));
    assert_eq!(vouched(&offer(ours, Some(&"a".repeat(64))), &signed, SIG, &[KEY]), None, "the manifest named another file");
    assert_eq!(vouched(&offer("other.dmg", None), &signed, SIG, &[KEY]), None, "not in the list");
    assert_eq!(vouched(&offer(ours, None), &signed.replace("6105", "6106"), SIG, &[KEY]), None, "changed after signing");
    assert_eq!(vouched(&offer(ours, None), &signed, SIG, &SUITE_PUBLIC_KEYS), None, "another key");
}

// issue: FG-026, FG-039
#[test]
fn what_the_install_answers_is_what_the_interface_shows() {
    let shown = |how| {
        let (m, after) = handed_msg(engine::handed_from(how));
        (Note::new(&m, false).key, after.as_millis())
    };
    assert_eq!(shown(Installation::Installing), ("common.appUpdate.installing".into(), 1500));
    for why in [Why::NotSigned, Why::DevBuild, Why::NotPackaged, Why::DiskImage, Why::Translocated, Why::NotWritable, Why::QuarantineRemains] {
        assert_eq!(shown(Installation::Handed { how: Opened::Mac, why }), ("common.appUpdate.openedMacCloses".into(), 6000), "{why:?}");
    }
    assert_eq!(shown(Installation::Handed { how: Opened::Windows, why: Why::NotMac }), ("common.appUpdate.openedWindows".into(), 0), "Windows: the app ends at once, ks-utility's script waits for it");
    for r in [Refusal::Signature, Refusal::Checksum, Refusal::WrongApp, Refusal::NotNewer, Refusal::PreviouslyFailed] {
        assert_eq!(why_not(&InstallError::Refused(r)), msg!("common.appUpdate.refused"), "{r:?}");
    }
    assert_eq!(why_not(&InstallError::Io(std::io::Error::other("disk full"))), msg!("common.appUpdate.installFailed", detail = "disk full"));
}

/// The interface reads these names (ks-utility's `UpdatesState`).
#[test]
fn the_view_has_the_names_the_interface_reads() {
    let (folder, net) = (Folder::new("view"), Arc::<Fake>::default());
    let seen = updater(&folder, &net).show(|v| {
        v.status = Status::CouldNotCheck;
        v.update = Some(News { version: "1.0.0".into(), summary: vec!["A".into()] });
        v.progress = Some(25);
        v.message = Some(Note::new(&msg!("common.appUpdate.downloadFailed", detail = "x"), true));
    });
    assert_eq!(
        serde_json::to_value(seen).unwrap(),
        json!({ "version": "0.6.1", "automatic": false, "status": "couldNotCheck", "update": { "version": "1.0.0", "summary": ["A"] },
            "progress": 25, "message": { "key": "common.appUpdate.downloadFailed", "params": { "detail": "x" }, "failure": true }, "rolledBack": null })
    );
}

// issue: FG-026
#[test]
fn the_update_must_carry_this_apps_identifier() {
    let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let (folder, net) = (Folder::new("identifier"), Arc::<Fake>::default());
    let id = |dev| updater_at("0.6.1", dev, &folder, &net).trust.bundle_id;
    assert_eq!(conf["identifier"].as_str(), Some(id(false).as_str()));
    assert_eq!(id(true), format!("{BUNDLE_ID}.dev"));
}

/// The real requests through `CurlTransport::for_loopback_http()`, to a server on this computer.
#[test]
fn texts_and_files_come_over_http_whole_or_not_at_all() {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for mut c in listener.incoming().flatten() {
            let mut request = Vec::new();
            let mut byte = [0];
            while !request.ends_with(b"\r\n\r\n") && matches!(c.read(&mut byte), Ok(1)) {
                request.push(byte[0]);
            }
            let request = String::from_utf8_lossy(&request).to_lowercase();
            let answer = match request.split(' ').nth(1).unwrap() {
                "/same" if request.contains("if-none-match: \"one\"") => "304 Not Modified\r\n\r\n",
                "/same" | "/file" => "200 OK\r\nETag: \"one\"\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello",
                "/cut" => "200 OK\r\nContent-Length: 9\r\nConnection: close\r\n\r\nhello",
                _ => "404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            };
            let _ = write!(c, "HTTP/1.1 {answer}");
        }
    });
    let transport = CurlTransport::for_loopback_http();
    let progress = Progress::new();
    let same = transport.page(&format!("{base}/same"), &[], 5, &progress).unwrap();
    assert_eq!(same.status, 200);
    assert_eq!(same.body, b"hello");
    assert_eq!(same.etag.as_deref(), Some("\"one\""));
    let unchanged = transport.page(&format!("{base}/same"), &[("If-None-Match", "\"one\"")], 5, &progress).unwrap();
    assert!(unchanged.unchanged);
    assert_eq!(unchanged.status, 304);
    assert!(transport.page(&format!("{base}/same"), &[], 4, &progress).is_err());
    assert!(matches!(transport.page(&format!("{base}/none"), &[], 5, &progress), Err(NetError::Http { status: 404, .. })));
    let folder = Folder::new("http");
    let file = folder.0.join("a.dmg");
    let dl = transport.download(&format!("{base}/file"), &file, 0, 1024, &progress).unwrap();
    assert_eq!((dl.bytes, std::fs::read(&file).unwrap().as_slice()), (5, &b"hello"[..]));
    assert!(transport.download(&format!("{base}/cut"), &file, 0, 1024, &progress).is_err(), "a download that ends early is a failure");
}

#[cfg(target_os = "macos")]
mod mac {
    use std::cell::RefCell;
    use std::collections::BTreeMap;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;

    use ks_utility::app_update::confirm;
    use ks_utility::app_update::install::{Context, Options, bundle_info, install_with_options, quarantine_remains};
    use ks_utility::app_update::signature::{SIGNATURE_NAME, SUMS_NAME};
    use ks_utility::sha256::sha256_file;

    use super::*;

    /// Not the app's own identifier: macOS must never take a test bundle for the real app.
    const ID: &str = "com.example.forge-test";
    const DMG: &str = "ks-forge-v0.6.0-macos-arm64.dmg";

    fn command(program: &str, args: &[&str]) -> String {
        let out = Command::new(program).args(args).output().unwrap_or_else(|e| panic!("{program}: {e}"));
        assert!(out.status.success(), "{program} {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8(out.stdout).unwrap().trim().to_owned()
    }

    /// A bundle whose program is a script that stays up for a moment.
    fn bundle(dir: &Path, id: &str, version: &str) -> PathBuf {
        let app = dir.join("Agni Forge.app");
        fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        let plist = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>{id}</string><key>CFBundleShortVersionString</key><string>{version}</string></dict></plist>"#
        );
        fs::write(app.join("Contents/Info.plist"), plist).unwrap();
        let exe = app.join("Contents/MacOS/ks-forge");
        fs::write(&exe, format!("#!/bin/sh\n# {version}\n/bin/sleep 20\n")).unwrap();
        fs::set_permissions(&exe, PermissionsExt::from_mode(0o755)).unwrap();
        app
    }

    /// A new key's public half, and its signature of `sums`.
    fn sign(folder: &Path, sums: &[u8]) -> (String, String) {
        let tool = concat!(env!("CARGO_MANIFEST_DIR"), "/../node_modules/ks-utility/typescript/tools/update-sign.mjs");
        assert!(Path::new(tool).is_file(), "run `npm ci` in shared/ first: the test signs with ks-utility's release tool");
        let path = |n: &str| folder.join(n).to_string_lossy().into_owned();
        let public = command("node", &[tool, "keygen", &path("key.pem")]);
        fs::write(folder.join("to-sign"), sums).unwrap();
        let out = Command::new("node")
            .args([tool, "sign", &path("to-sign"), &path("to-sign.sig"), "--public-keys", &public])
            .env("KS_UPDATE_KEY", fs::read_to_string(folder.join("key.pem")).unwrap())
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        (public, fs::read_to_string(folder.join("to-sign.sig")).unwrap())
    }

    /// An installed app, a newer release of it and the key that signed the release.
    struct Case {
        folder: Folder,
        installed: PathBuf,
        updater: Updater<Fake>,
        started: RefCell<Vec<Vec<String>>>,
    }

    /// What the release holds besides a good update.
    #[derive(Default)]
    struct Release {
        id: Option<&'static str>,
        version: Option<&'static str>,
        /// The signed checksums name another file content.
        wrong_sum: bool,
        /// Listed in the release, but the server does not have it.
        missing: Option<&'static str>,
        /// The server sends other bytes than the release holds.
        swapped: Option<&'static str>,
    }

    impl Case {
        fn new(name: &str, release: Release) -> Case {
            let folder = Folder::new(name);
            fs::create_dir_all(folder.0.join("home")).unwrap();
            let installed = bundle(&folder.0.join("Applications"), ID, "0.5.0");
            let image = folder.0.join("image");
            bundle(&image, release.id.unwrap_or(ID), release.version.unwrap_or("0.6.0"));
            let dmg = folder.0.join("made.dmg");
            // `makehybrid` attaches no device; `create` can leave its own attached when tests run side by side.
            command("/usr/bin/hdiutil", &["makehybrid", "-quiet", "-hfs", "-default-volume-name", "Agni Forge Test", "-o", &dmg.to_string_lossy(), &image.to_string_lossy()]);
            let sha = if release.wrong_sum { "0".repeat(64) } else { sha256_file(&dmg).unwrap() };
            let sums = format!("{sha}  {DMG}\n").into_bytes();
            let (public, signature) = sign(&folder.0, &sums);
            let mut files =
                HashMap::from([(DMG.to_owned(), fs::read(&dmg).unwrap()), (SUMS_NAME.to_owned(), sums), (SIGNATURE_NAME.to_owned(), signature.into_bytes())]);
            if let Some(n) = release.missing {
                files.remove(n);
            }
            if let Some(b) = release.swapped.and_then(|n| files.get_mut(n)) {
                b[0] = if b[0] == b'0' { b'1' } else { b'0' };
            }
            let net = Arc::<Fake>::default();
            *net.files.lock().unwrap() = files;
            folder.write(&Saved { entry: own_entry(&manifest_with("0.6.0", "mac-v0.6.0", DMG, &sha)), ..Saved::default() });
            let mut updater = updater_at("0.5.0", false, &folder, &net);
            updater.trust = Trust { public_keys: vec![public], bundle_id: ID.into(), current_version: "0.5.0".into() };
            Case { folder, installed, updater, started: RefCell::default() }
        }

        fn root(&self) -> &Path {
            &self.folder.0
        }

        /// The download and the install, as the two steps of `Updater`, for the bundle in the
        /// folder. Answers with the key of what the person is told.
        fn install(&self, retry_failed: bool) -> Result<String, String> {
            let u = &self.updater;
            if !run(u.download()) {
                return Err(message(u).0);
            }
            let ready = u.keep(None).expect("downloaded");
            let start = |c: &[String]| {
                self.started.borrow_mut().push(c.to_vec());
                Ok(())
            };
            let mut gone = Command::new("/usr/bin/true").spawn().unwrap();
            gone.wait().unwrap();
            let ctx = Context { os: "macos", exe: Some(self.installed.join("Contents/MacOS/ks-forge")), pid: gone.id(), start: &start };
            let options = Options { home: self.root().join("home"), retry_failed, grace_seconds: 30, ceiling_seconds: 3 };
            install_with_options(&ready.verified.file, APP_NAME, &ready.verified.sums, Some(&ready.verified.signature), &u.trust, &ctx, &options)
                .map(|how| Note::new(&handed_msg(engine::handed_from(how)).0, false).key)
                .map_err(|e| Note::new(&why_not(&e), true).key)
        }

        fn version(&self) -> String {
            bundle_info(&self.installed).unwrap().version
        }

        /// Every file of the folder the app is installed in, with its content.
        fn applications(&self) -> BTreeMap<PathBuf, Vec<u8>> {
            fn walk(dir: &Path, all: &mut BTreeMap<PathBuf, Vec<u8>>) {
                for e in fs::read_dir(dir).unwrap() {
                    let p = e.unwrap().path();
                    if p.is_dir() { walk(&p, all) } else { all.insert(p.clone(), fs::read(&p).unwrap()).map_or((), drop) }
                }
            }
            let mut all = BTreeMap::new();
            walk(self.installed.parent().unwrap(), &mut all);
            all
        }

        /// Runs the swap script that was started last; the app is opened by a script that starts
        /// its program, so no window opens. With `starts`, the new app calls the two helpers.
        fn swap(&self, starts: bool) {
            let opener = self.root().join("opener.sh");
            fs::write(&opener, "#!/bin/sh\n( \"$2/Contents/MacOS/ks-forge\" >/dev/null 2>&1 & )\n").unwrap();
            fs::set_permissions(&opener, PermissionsExt::from_mode(0o755)).unwrap();
            let mut c = self.started.borrow().last().unwrap().clone();
            assert_eq!(c[6], "/usr/bin/open");
            c[6] = opener.to_string_lossy().into_owned();
            let mut script = Command::new(&c[0]).args(&c[1..]).spawn().unwrap();
            let t = std::time::Instant::now();
            while !(self.installed.is_dir() && self.version() == "0.6.0") {
                assert!(t.elapsed() < Duration::from_secs(20), "the new app was never put in place");
                std::thread::sleep(Duration::from_millis(50));
            }
            confirm::on_start_for(Some(&self.installed), SystemTime::now());
            if starts {
                assert!(confirm::confirm_startup_for(Some(&self.installed)));
            }
            assert!(script.wait().unwrap().success());
            let _ = Command::new("/usr/bin/pkill").arg("-f").arg(self.installed.join("Contents/MacOS")).status();
        }

        fn names(&self) -> Vec<String> {
            fs::read_dir(self.installed.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect()
        }
    }

    const INSTALLING: &str = "common.appUpdate.installing";
    const REFUSED: &str = "common.appUpdate.refused";

    // issue: FG-026
    #[test]
    fn a_signed_update_replaces_the_app_in_place_and_keeps_the_persons_data() {
        let case = Case::new("good", Release::default());
        let settings = case.root().join("home/Library/Application Support/com.example.forge-test/settings.json");
        fs::create_dir_all(settings.parent().unwrap()).unwrap();
        fs::write(&settings, "{}").unwrap();
        assert_eq!(case.install(false).as_deref(), Ok(INSTALLING));
        assert_eq!(case.version(), "0.5.0", "nothing is replaced while the app runs");
        case.swap(true);
        assert_eq!(case.version(), "0.6.0");
        assert_eq!(case.names(), ["Agni Forge.app"], "no previous copy or state file stays");
        assert!(!quarantine_remains(&case.installed), "Gatekeeper is not asked again");
        assert_eq!(fs::read_to_string(&settings).unwrap(), "{}");
    }

    // issue: FG-029
    #[test]
    fn an_update_under_the_new_name_replaces_an_app_that_still_has_the_old_file_name() {
        let mut case = Case::new("renamed", Release::default());
        let old = case.installed.with_file_name("KS Forge.app");
        fs::rename(&case.installed, &old).unwrap();
        case.installed = old;
        assert_eq!(case.install(false).as_deref(), Ok(INSTALLING));
        case.swap(true);
        assert_eq!(case.version(), "0.6.0");
        assert_eq!(case.names(), ["KS Forge.app"], "the file keeps its name, and there is one app");
    }

    // issue: FG-026
    #[test]
    fn an_update_that_proves_nothing_is_refused_and_the_installed_app_is_untouched() {
        let refused = |case: &Case, name: &str, why: &str| {
            let before = case.applications();
            assert_eq!(case.install(false), Err(why.to_owned()), "{name}");
            assert_eq!(case.applications(), before, "{name}");
            assert!(case.started.borrow().is_empty(), "{name}: no swap was started");
        };
        for (name, release) in [
            ("other-app", Release { id: Some("com.example.other"), ..Release::default() }),
            ("older", Release { version: Some("0.4.2"), ..Release::default() }),
            ("same", Release { version: Some("0.5.0"), ..Release::default() }),
            ("sums", Release { swapped: Some(SUMS_NAME), ..Release::default() }),
            ("signature", Release { swapped: Some(SIGNATURE_NAME), ..Release::default() }),
        ] {
            refused(&Case::new(name, release), name, REFUSED);
        }
        for (name, release) in [("checksum", Release { wrong_sum: true, ..Release::default() }), ("file", Release { swapped: Some(DMG), ..Release::default() })] {
            let case = Case::new(name, release);
            refused(&case, name, "common.appUpdate.damaged");
            assert!(!case.root().join("app-update").join(DMG).exists(), "{name}: deleted");
        }
        for n in [DMG, SUMS_NAME, SIGNATURE_NAME] {
            refused(&Case::new("missing", Release { missing: Some(n), ..Release::default() }), n, "common.appUpdate.downloadFailed");
        }
        // A good release, but signed by a key that is not the suite's.
        let mut case = Case::new("other-key", Release::default());
        case.updater.trust.public_keys = Trust::suite(BUNDLE_ID, "0.5.0").public_keys;
        refused(&case, "other-key", REFUSED);
    }

    // issue: FG-026
    #[test]
    fn a_version_that_does_not_start_is_put_back_and_installed_again_only_when_asked() {
        let case = Case::new("rollback", Release::default());
        assert_eq!(case.install(false).as_deref(), Ok(INSTALLING));
        case.swap(false);
        assert_eq!(case.version(), "0.5.0", "the previous app is back");
        assert_eq!(case.names(), ["Agni Forge.app"]);
        let before = case.applications();
        assert_eq!(case.install(false), Err(REFUSED.into()));
        assert_eq!(case.applications(), before);
        // "Install" in the pop-up is the person asking (`Updater::install`).
        assert_eq!(case.install(true).as_deref(), Ok(INSTALLING));
        case.swap(true);
        assert_eq!(case.version(), "0.6.0");
    }
}
