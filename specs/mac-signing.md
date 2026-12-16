---
type: Specification
title: Mac signing (D52)
description: How Agni Forge's Mac builds are signed with one free self-signed certificate so macOS privacy grants survive in-app updates, the secrets, and the build A to build B test.
tags: [macos, signing, tcc, release, d52]
---

# Mac signing (D52)

Owner decision D52 (2026-12-15): no paid Apple certificate. One free self-signed code-signing certificate ("KS Suite Mac Signing"), kept only as GitHub secrets, signs every Mac build. macOS ties a privacy grant (Full Disk Access, Desktop/Documents/Downloads) to the app's *designated requirement*. An ad hoc build's requirement is its `cdhash`, which changes with every build, so each update loses the grant. A certificate-signed build's requirement is `identifier "com.ks.forge" and certificate leaf = H"<sha1>"`, the same in every build, so the grant survives.

## Where the app is signed

- `shared/src-tauri/tauri.conf.json` has `bundle.macOS.signingIdentity: "-"`: Tauri signs ad hoc (hardened runtime, no entitlements). That stays, so local builds work with no certificate.
- `.github/workflows/release.yml`, job `mac`, then seals the app again: `scripts/mac/check-bundle.sh` (purpose strings are in the built app), `import-cert.sh` (temporary keychain), `sign-app.sh` (nested code deepest first, then the app with `-r` designated requirement; hardened runtime; `--timestamp=none`; no `--deep`), `verify-signed.sh` (the requirement names the app and this certificate, not a cdhash), then the self-test and the dmg. `remove-keychain.sh` runs with `if: always()`.
- ks-utility's `tauri-app-release-check.yml` and `-publish.yml` do not sign or check Mac code. The bundle holds one program (`Contents/MacOS/ks-forge`), so nothing is nested today; the script handles frameworks and helpers if they come.
- The shared scripts are meant to move to ks-utility as a reusable action so the other Mac apps use them (offer after the test below passes). Until then these scripts are the source; ks-utility's proposed copy is a patch, not applied.

## Secrets

| Secret | Holds |
|---|---|
| `KS_MAC_CERT_P12_BASE64` | the `.p12` (certificate and key), base64 |
| `KS_MAC_CERT_PASSWORD` | its password |

Made by `scripts/mac/make-signing-cert.sh` (run by the owner; `--dry-run` shows the plan). Only the "Import the signing certificate" step of `release.yml` sees them; the workflow has no pull request trigger and `import-cert.sh` refuses a pull request event that carries them. Without them (a fork, a DEV rehearsal) the build is signed **ad hoc** with a warning. A real release in `kslabs-apps/agni-forge` (not a rehearsal) without them fails, so no unsigned-by-certificate release goes out by accident. Names follow the suite's `KS_` secrets (`KS_UPDATE_KEY`); they are not the `APPLE_*` names so Tauri never tries its own import.

## What the updater checks

ks-utility `app_update` (read only here): the update is accepted on the suite's update-key signature over `SHA256SUMS`, the file's checksum, the bundle ID, and a higher version inside the dmg. It does not read the code signature, Team ID or certificate; `mac-swap.sh` moves the new app into place by `mv`. So an update from an ad hoc build to a certificate-signed build is accepted. The grant does not carry over that first time (the old grant was for a cdhash), so the person grants once more; from then on updates keep it. A first install still shows "unidentified developer" (accepted in D52).

## Test: build A to build B

1. Two DEV builds from the **Release** workflow rehearsal, both with the secrets set (A = version 0.0.1 older, B = newer), and the ad hoc baseline from a run without secrets.
2. Install A into `~/Applications/aiDevTest/` (`scripts/install-dev-mac.sh`; never `/Applications`). Open it once.
3. System Settings, Privacy & Security, Full Disk Access: add A by hand and switch it on.
4. In A's terminal: `ls ~/Downloads` works (no prompt, no "Operation not permitted").
5. Update in place to B (Settings, App updates). B opens.
6. In B's terminal: `ls ~/Downloads` still works with no prompt. Pass.
7. `codesign -d -r- "<app>"` for A and B: both `designated => identifier ... and certificate leaf = H"..."`, the same hash.
8. Baseline: repeat 2 to 6 with two ad hoc builds. After the update `ls ~/Downloads` fails ("Operation not permitted") and the privacy bar shows; Full Disk Access shows the old entry that no longer applies. This confirms the grant is lost without the certificate.

## Proving it on a runner without the real certificate

`.github/workflows/mac-signing-check.yml` (manual, read-only, 10 minutes, no repository secret) makes a throwaway certificate with `make-signing-cert.sh`, imports it with `import-cert.sh`, signs two tiny apps with different contents, and checks both have the same designated requirement (different cdhash) and that each satisfies the other's. On CI `import-cert.sh` marks the certificate trusted with `sudo -n security add-trusted-cert -d ... System.keychain` under a time limit and `remove-keychain.sh` takes that away; outside CI it changes no trust. A failing `set-key-partition-list` or trust stops the job with a clear error instead of waiting for a password window.
