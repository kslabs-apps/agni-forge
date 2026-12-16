// Tests of the signed Mac update (updates.rs), included in its `tests` module. Bundles, disk
// images, the "release" (a server on this computer) and the signing key are made in a temporary
// folder; no installed app, no real release and no real key is touched, and no window opens.

// issue: FG-026
#[test]
fn every_answer_of_the_signed_install_becomes_a_word_for_the_interface() {
    use install::Why;
    let word = |r| opened_from(r, "0.6.0");
    assert_eq!(word(Ok(Installation::Installing)), Ok("installing"));
    let whys = [Why::NotSigned, Why::DevBuild, Why::NotPackaged, Why::DiskImage, Why::Translocated, Why::NotWritable, Why::QuarantineRemains];
    for why in whys {
        assert_eq!(word(Ok(Installation::Handed { how: Opened::Mac, why })), Ok("macos-closes"), "{why:?}");
    }
    assert_eq!(word(Ok(Installation::Handed { how: Opened::Windows, why: Why::NotMac })), Ok("windows"));
    for r in [Refusal::Signature, Refusal::Checksum, Refusal::WrongApp, Refusal::NotNewer] {
        assert_eq!(word(Err(InstallError::Refused(r))), Ok("refused"), "{r:?}");
    }
    assert_eq!(word(Err(InstallError::Refused(Refusal::PreviouslyFailed))), Err(msg!("update.previouslyFailed", version = "0.6.0")));
    assert_eq!(word(Err(InstallError::Io(std::io::Error::other("disk full")))), Err(msg!("common.appUpdate.installFailed", detail = "disk full")));
}

// issue: FG-026
#[test]
fn the_update_must_carry_this_apps_identifier() {
    let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    assert_eq!(conf["identifier"].as_str(), Some(BUNDLE_ID));
}

// issue: FG-026
#[test]
fn the_signed_checksums_come_from_the_release_that_is_installed() {
    let dmg = |v: &str| format!("ks-forge-v{v}-macos-arm64.dmg");
    let list = format!(
        "[{},{}]",
        entry("mac-v0.6.0", &[&dmg("0.6.0"), "SHA256SUMS", "SHA256SUMS.sig"]),
        entry("v0.5.0", &[&dmg("0.5.0"), "SHA256SUMS", "SHA256SUMS.sig"])
    );
    let found = |json: &str| {
        let release = app_update::parse_releases(json, &repo(), Platform::MacosArm64).unwrap().release;
        let asset = app_update::pick_asset(&release.assets, Platform::MacosArm64, &repo()).unwrap().clone();
        Found::new(release.version.clone(), asset, &release)
    };
    let f = found(&list);
    let base = format!("https://github.com/{REPO}/releases/download/mac-v0.6.0/");
    assert_eq!(f.installer.url, format!("{base}{}", dmg("0.6.0")));
    assert_eq!(f.sums.unwrap().url, format!("{base}SHA256SUMS"));
    assert_eq!(f.signature.unwrap().url, format!("{base}SHA256SUMS.sig"));
    // No signature: ks-utility hands the disk image to the system (`Why::NotSigned`). No checksums:
    // it is opened as before.
    let f = found(&format!("[{}]", entry("v0.6.0", &[&dmg("0.6.0"), "SHA256SUMS"])));
    assert!(f.sums.is_some() && f.signature.is_none());
    let f = found(&format!("[{}]", entry("v0.6.0", &[&dmg("0.6.0")])));
    assert!(f.sums.is_none() && f.signature.is_none());
}

#[cfg(target_os = "macos")]
mod mac {
    use std::cell::RefCell;
    use std::collections::{BTreeMap, HashMap};
    use std::fs;
    use std::io::{Read, Write};
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;

    use ks_utility::app_update::confirm;
    use ks_utility::app_update::install::{Context, Options, bundle_info, install_with_options, quarantine_remains};
    use ks_utility::sha256::{sha256_file, sha256_hex};

    use super::*;

    /// Not the app's own identifier: macOS must never take a test bundle for the real app.
    const ID: &str = "com.example.forge-test";
    const DMG: &str = "ks-forge-v0.6.0-macos-arm64.dmg";

    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("ksforge-signed-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(dir.join("home")).unwrap();
            Folder(dir.canonicalize().unwrap())
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn run(program: &str, args: &[&str]) -> String {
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
        let public = run("node", &[tool, "keygen", &path("key.pem")]);
        fs::write(folder.join("to-sign"), sums).unwrap();
        let out = Command::new("node")
            .args([tool, "sign", &path("to-sign"), &path("to-sign.sig"), "--public-keys", &public])
            .env("KS_UPDATE_KEY", fs::read_to_string(folder.join("key.pem")).unwrap())
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        (public, fs::read_to_string(folder.join("to-sign.sig")).unwrap())
    }

    /// Serves `files` by name on this computer, until the test process ends.
    fn serve(files: HashMap<String, Vec<u8>>) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for mut c in listener.incoming().flatten() {
                let mut request = Vec::new();
                let mut byte = [0];
                while !request.ends_with(b"\r\n\r\n") && matches!(c.read(&mut byte), Ok(1)) {
                    request.push(byte[0]);
                }
                let request = String::from_utf8_lossy(&request).into_owned();
                let name = request.split(' ').nth(1).unwrap_or("/").trim_start_matches('/');
                let (status, body) = files.get(name).map_or(("404 Not Found", &[][..]), |b| ("200 OK", b));
                let _ = write!(c, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = c.write_all(body);
            }
        });
        base
    }

    /// An installed app, a newer release of it and the key that signed the release.
    struct Case {
        folder: Folder,
        installed: PathBuf,
        found: Found,
        trust: Trust,
        started: RefCell<Vec<Vec<String>>>,
    }

    /// What the release holds besides a good update.
    #[derive(Default)]
    struct Release {
        id: Option<&'static str>,
        version: Option<&'static str>,
        /// The signed checksums name another file content.
        wrong_sum: bool,
        /// The checksums were changed after they were signed.
        wrong_signature: bool,
        unsigned: bool,
        /// Listed in the release, but the server does not have it.
        missing: Option<&'static str>,
        /// The server sends other bytes than the release lists.
        swapped: Option<&'static str>,
    }

    impl Case {
        fn new(name: &str, release: Release) -> Case {
            let folder = Folder::new(name);
            let installed = bundle(&folder.0.join("Applications"), ID, "0.5.0");
            let image = folder.0.join("image");
            bundle(&image, release.id.unwrap_or(ID), release.version.unwrap_or("0.6.0"));
            let dmg = folder.0.join("made.dmg");
            // `makehybrid` attaches no device; `create` can leave its own attached when tests run side by side.
            run("/usr/bin/hdiutil", &["makehybrid", "-quiet", "-hfs", "-default-volume-name", "Agni Forge Test", "-o", &dmg.to_string_lossy(), &image.to_string_lossy()]);
            let sha = if release.wrong_sum { "0".repeat(64) } else { sha256_file(&dmg).unwrap() };
            let mut sums = format!("{sha}  {DMG}\n").into_bytes();
            let (public, signature) = sign(&folder.0, &sums);
            if release.wrong_signature {
                sums.push(b'\n');
            }
            let mut files = HashMap::from([
                (DMG.to_owned(), fs::read(&dmg).unwrap()),
                (SUMS_NAME.to_owned(), sums),
                (SIGNATURE_NAME.to_owned(), signature.into_bytes()),
            ]);
            let listed: BTreeMap<String, (u64, String)> = files.iter().map(|(n, b)| (n.clone(), (b.len() as u64, sha256_hex(b)))).collect();
            if let Some(n) = release.missing {
                files.remove(n);
            }
            if let Some(b) = release.swapped.and_then(|n| files.get_mut(n)) {
                b[0] ^= 1;
            }
            let base = serve(files);
            let asset = |n: &str| Asset { name: n.into(), size: listed[n].0, url: format!("{base}{n}"), sha256: listed[n].1.clone() };
            let found = Found {
                version: "0.6.0".into(),
                installer: asset(DMG),
                sums: Some(asset(SUMS_NAME)),
                signature: (!release.unsigned).then(|| asset(SIGNATURE_NAME)),
            };
            let trust = Trust { public_keys: vec![public], bundle_id: ID.into(), current_version: "0.5.0".into() };
            Case { folder, installed, found, trust, started: RefCell::default() }
        }

        /// The download and the install, as `Updater::install`, for the bundle in the folder.
        async fn install(&self, retry_failed: bool) -> Result<&'static str, Msg> {
            let files = fetch_files(&self.found, &self.folder.0.join("app-update")).await?;
            let (sums, signature) = files.signed.expect("the release lists its checksums");
            // Without a signature ks-utility would open the disk image in Finder.
            let signature = signature.expect("the test never hands a disk image to the system");
            let start = |c: &[String]| {
                self.started.borrow_mut().push(c.to_vec());
                Ok(())
            };
            let mut gone = Command::new("/usr/bin/true").spawn().unwrap();
            gone.wait().unwrap();
            let ctx = Context { os: "macos", exe: Some(self.installed.join("Contents/MacOS/ks-forge")), pid: gone.id(), start: &start };
            let options = Options { home: self.folder.0.join("home"), retry_failed, grace_seconds: 30, ceiling_seconds: 3 };
            opened_from(install_with_options(&files.installer, APP_NAME, &sums, Some(&signature), &self.trust, &ctx, &options), &self.found.version)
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
            let opener = self.folder.0.join("opener.sh");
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

    // issue: FG-026
    #[tokio::test]
    async fn a_signed_update_replaces_the_app_in_place_and_keeps_the_persons_data() {
        let case = Case::new("good", Release::default());
        let settings = case.folder.0.join("home/Library/Application Support/com.example.forge-test/settings.json");
        fs::create_dir_all(settings.parent().unwrap()).unwrap();
        fs::write(&settings, "{}").unwrap();
        assert_eq!(case.install(false).await, Ok("installing"));
        assert_eq!(case.version(), "0.5.0", "nothing is replaced while the app runs");
        case.swap(true);
        assert_eq!(case.version(), "0.6.0");
        assert_eq!(case.names(), ["Agni Forge.app"], "no previous copy or state file stays");
        assert!(!quarantine_remains(&case.installed), "Gatekeeper is not asked again");
        assert_eq!(fs::read_to_string(&settings).unwrap(), "{}");
    }

    // issue: FG-029
    #[tokio::test]
    async fn an_update_under_the_new_name_replaces_an_app_that_still_has_the_old_file_name() {
        let mut case = Case::new("renamed", Release::default());
        let old = case.installed.with_file_name("KS Forge.app");
        fs::rename(&case.installed, &old).unwrap();
        case.installed = old;
        assert_eq!(case.install(false).await, Ok("installing"));
        case.swap(true);
        assert_eq!(case.version(), "0.6.0");
        assert_eq!(case.names(), ["KS Forge.app"], "the file keeps its name, and there is one app");
    }

    // issue: FG-026
    #[tokio::test]
    async fn an_update_that_proves_nothing_is_refused_and_the_installed_app_is_untouched() {
        let cases = [
            ("signature", Release { wrong_signature: true, ..Release::default() }),
            ("checksum", Release { wrong_sum: true, ..Release::default() }),
            ("other-app", Release { id: Some("com.example.other"), ..Release::default() }),
            ("older", Release { version: Some("0.4.2"), ..Release::default() }),
            ("same", Release { version: Some("0.5.0"), ..Release::default() }),
        ];
        for (name, release) in cases {
            let case = Case::new(name, release);
            let before = case.applications();
            assert_eq!(case.install(false).await, Ok("refused"), "{name}");
            assert_eq!(case.applications(), before, "{name}");
            assert!(case.started.borrow().is_empty(), "{name}: no swap was started");
        }
        // A good release, but signed by a key that is not the suite's.
        let mut case = Case::new("other-key", Release::default());
        case.trust.public_keys = Trust::suite(BUNDLE_ID, "0.5.0").public_keys;
        let before = case.applications();
        assert_eq!(case.install(false).await, Ok("refused"));
        assert_eq!(case.applications(), before);
    }

    // issue: FG-026
    #[tokio::test]
    async fn a_listed_file_that_is_missing_or_changed_stops_the_update() {
        for n in [SUMS_NAME, SIGNATURE_NAME] {
            let case = Case::new("missing", Release { missing: Some(n), ..Release::default() });
            assert_eq!(case.install(false).await, Err(msg!("common.appUpdate.downloadFailed", detail = "HTTP 404")), "{n}");
        }
        for n in [DMG, SUMS_NAME, SIGNATURE_NAME] {
            let case = Case::new("swapped", Release { swapped: Some(n), ..Release::default() });
            assert_eq!(case.install(false).await, Err(msg!("common.appUpdate.damaged")), "{n}");
            assert!(!case.folder.0.join("app-update").join(n).exists(), "{n} is deleted");
        }
    }

    // issue: FG-026
    #[tokio::test]
    async fn a_release_without_a_signature_still_brings_its_checksums() {
        let case = Case::new("unsigned", Release { unsigned: true, ..Release::default() });
        let files = fetch_files(&case.found, &case.folder.0.join("app-update")).await.unwrap();
        assert!(matches!(files.signed, Some((_, None))), "ks-utility then hands the disk image to the system");
    }

    // issue: FG-026
    #[tokio::test]
    async fn a_version_that_does_not_start_is_put_back_and_installed_again_only_when_asked() {
        let case = Case::new("rollback", Release::default());
        assert_eq!(case.install(false).await, Ok("installing"));
        case.swap(false);
        assert_eq!(case.version(), "0.5.0", "the previous app is back");
        assert_eq!(case.names(), ["Agni Forge.app"]);
        let before = case.applications();
        assert_eq!(case.install(false).await, Err(msg!("update.previouslyFailed", version = "0.6.0")));
        assert_eq!(case.applications(), before);
        assert_eq!(case.install(true).await, Ok("installing"));
        case.swap(true);
        assert_eq!(case.version(), "0.6.0");
    }
}
