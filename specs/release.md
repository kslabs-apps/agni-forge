---
type: Playbook
title: Releasing
description: This app's release files, checks and steps within the suite's release cycle.
tags: [release, ci, macos, windows]
---

# Releasing

The suite's [release cycle](https://github.com/kumasumit/ks-suite/blob/main/specs/release-cycle.md) applies. `.github/workflows/release.yml` calls ks-utility's shared Tauri workflows at `@main` (always its newest release) ([Tauri apps](https://github.com/kslabs-apps/ks-utility/blob/main/specs/release-workflow.md)): `tauri-app-release-check.yml` (tag format, higher than earlier tags, on `main`, dated CHANGELOG section) before our own macOS and Windows build jobs, and `tauri-app-release-publish.yml` (attest, check, publish) after them. Since v0.2.1 attestations are signed by that publish workflow: `gh attestation verify <file> -R kslabs-apps/agni-forge --signer-workflow kslabs-apps/ks-utility/.github/workflows/tauri-app-release-publish.yml`.

## Tags

Each system has its own version (KS-Suite [Platform tags](https://github.com/kumasumit/ks-suite/blob/main/specs/versioning-signing.md)):

| Tag | Builds | Marked latest | CHANGELOG heading |
|---|---|---|---|
| `vX.Y.Z` | macOS and Windows | yes | `## [X.Y.Z] - YYYY-MM-DD` |
| `mac-vX.Y.Z` | macOS only | no | `## [macOS X.Y.Z] - YYYY-MM-DD` |
| `windows-vX.Y.Z` | Windows only | no | `## [Windows X.Y.Z] - YYYY-MM-DD` |

A new tag must be higher than its system's own tags and every plain tag (a plain tag: higher than every tag); the workflow checks this before building. The app's updater reads the release list and takes the newest release for its system, so a release that is not "latest" still reaches it. `v0.2.0` is the bridge release: plain, both systems, the first whose builds read the release list (v0.1.0 reads only `releases/latest`). A rehearsal takes the version and `platform` (`all`, `mac`, `windows`).

## Files

| System | File | Built on |
|---|---|---|
| macOS (Apple silicon) | `ks-forge-v<version>-macos-arm64.dmg` (plain and `mac-v` tags) | `macos-15`, or the repository variable `KS_MAC_RUNNER` |
| Windows (x64) | `ks-forge-v<version>-windows-x64-setup.exe` (NSIS, per user, no admin; plain and `windows-v` tags) | `windows-2025` |

These names match ks-utility's [app-update](https://github.com/kslabs-apps/ks-utility/blob/main/specs/app-update.md) rules, so the app finds its own update.

## Checks before publishing
- The tag is `vX.Y.Z`, `mac-vX.Y.Z` or `windows-vX.Y.Z` on `main`, higher than the tags before it; `CHANGELOG.md` has its dated section.
- Unit tests, Rust tests and the language check on both systems.
- macOS: the app's version is the tag's, the signature verifies, and the app holds no self-test.
- Windows: the installer installs silently with File Explorer's menu entry, the app holds no self-test, and it uninstalls cleanly.
- In the same two jobs, ks-utility's `verify-installer`: version and identity against the previous release, install, start, clean exit; then the **[self-test](self-test.md)** of the DEV build of the same commit, made after the release's file and never uploaded. Their `verified` outputs go to the publish workflow, which drafts nothing without a self-test PASS on each system and starts no Mac or Windows runner of its own.
- Exactly the tag's files (two for a plain tag, one for a platform tag), unchanged between jobs (SHA-256), each with a build provenance attestation.

## The 2026-11-26 account move

The repository moved from `kslabs-apps/agni-forge` to `kslabs-apps/agni-forge`. GitHub forwards the old API address, but a v0.1.0 copy accepts only files under `https://github.com/kslabs-apps/agni-forge/releases/download/`, so it reports no installer for v0.2.0: v0.1.0 users install v0.2.0 by hand once (the release notes say so). From v0.2.0 on, the app reads the new address.

## The change of name

From the first release in this repository the app is **Agni Forge** (DEV: Agni Forge DEV); up to 0.5.0 it was KS Forge. 0.5.0 and older look for updates at the old address, so this release is installed once by hand (the CHANGELOG says so).

| Derived from the product name | Now | What keeps working |
|---|---|---|
| macOS bundle, disk image, menus, About, window title | `Agni Forge.app` | Dragged beside `KS Forge.app`; the person deletes the old one. Same identifier and certificate, so the privacy grants stay |
| Windows program folder, shortcuts, `Uninstall\<name>` and `Software\<publisher>\<name>` keys | `%LOCALAPPDATA%\Agni Forge` | `NSIS_HOOK_PREINSTALL` in `desktop/windows/hooks.nsh` removes the old copy with its own uninstaller (`FG-029`) |
| Windows Installer (MSI) upgrade code, which Tauri derives from the name | pinned: `dbf3af0c-2fb2-5a71-ad1c-313e64ca13a5`, the one of "KS Forge" | No MSI was ever released; it must still never change |
| The name in the download mark and in update messages (`updates.rs`, `app.ts`) | Agni Forge | An update is matched by identifier, never by name |

Not derived from it, and unchanged: the identifier `com.ks.forge`, with it the settings, session, history and WebView2 folders and the taskbar identity; the program `ks-forge`; the Explorer key `KSForge`; environment names; release file names.

**In-place Mac update across names:** ks-utility finds the app in the disk image by its identifier and puts it at the path of the running one. A copy that is still called `KS Forge.app` therefore keeps that file name and becomes the new version inside (tested in `updates_test.rs`).

**The old Windows copy:** only the uninstaller at exactly `%LOCALAPPDATA%\KS Forge\uninstall.exe` is run, with `/S _?=<folder>` so that the installer can wait for it. Tauri's uninstaller keeps app data when silent (only its own checkbox deletes it) and would end a running app without asking, so the hook asks first, as every update does. If it fails, the new version is installed all the same. The DEV installer has none of this. Proof on a real computer, once: `fg-checks.ps1 -UpgradeFrom ks-forge-v0.5.0-windows-x64-setup.exe -UpgradeTo <the new setup>`.

## Landing page card

`ks-suite.json` in the repository root is this app's card on the KS-Suite landing page, read from `main` (the released app). It reaches `main` with each release; change it on `dev` when the platforms or description change.

## Icons

Every icon is Agni Forge's own, drawn by `scripts/make-icon.py` and turned into all sizes with `npm run tauri icon` (KS-Suite [App icons](https://github.com/kumasumit/ks-suite/blob/main/specs/conventions.md)): `.icns` for the app, Dock and dmg; `.ico` with 16 to 256 px for the exe, window, taskbar, jump list and, named explicitly, the NSIS installer and uninstaller; PNGs for the window. `scripts/test/icons.test.mjs` checks the files and sizes.

## Signing
- macOS: signed with the suite's free self-signed certificate (D52, [Mac signing](mac-signing.md)), so privacy grants survive updates; ad hoc when the secrets are absent (forks, DEV rehearsals); a release without them fails. Not notarised: the first open still needs the "unidentified developer" steps. Windows: no Authenticode yet.
- Secrets `KS_MAC_CERT_P12_BASE64` and `KS_MAC_CERT_PASSWORD` (made by `scripts/mac/make-signing-cert.sh`). The four `ks-release` secrets are set on the repository; this desktop-only app does not use them.
- **In-app Mac updates** (`FG-026`) need `SHA256SUMS.sig`: the publish workflow signs `SHA256SUMS` with the secret `KS_UPDATE_KEY`. A release without it still reaches the app, but the person has to drag the app from the disk image.

## DEV, test, approval, production

The owner's rule for every KS-Suite app since 2026-11-27 ([release cycle](https://github.com/kumasumit/ks-suite/blob/main/specs/release-cycle.md), "DEV, test, approval, production"); it replaced "build, test, release, no waiting":

- All work is on `dev`, which starts from `main` (the latest production release).
- A **DEV build** is a rehearsal of the release workflow on `dev` (manual run): it builds and checks both systems' files, publishes nothing, and keeps them as run artifacts for the owner to test by hand. Fixes get new DEV builds.
- A **production tag** (`vX.Y.Z`, `mac-vX.Y.Z` or `windows-vX.Y.Z`) needs the owner's explicit approval **for that platform**, given in the conversation; approval for one platform never covers another. The only exception is a platform's first-ever release. `v0.2.3` on ks-utility v0.18.4 was Agni Forge's initial-rollout release under this rule.
- A new ks-utility version moves the pin on `dev` (the bump workflow) but never starts a release.
- macOS and Windows may ship unsigned; every release attaches `SHA256SUMS` and its notes record the ks-utility version (ks-utility's publish workflow adds both).
- Nothing is committed or released while a test fails. A feature raises MINOR, a fix raises PATCH.

## Steps

0. The ks-utility pin is on its newest tag: `.github/workflows/ks-utility-bump.yml` moves it the day a tag is out (tested, its own commit on `dev`); the release check refuses an older pin and runs `ks-suite-check` before anything is built.

GitHub starts a workflow by hand only when its file is on the default branch, so for the very first release `main` was fast-forwarded to a green `dev` before the rehearsal (2026-11-24); from then on the order below holds.

1. On `dev`: CI green (a push runs it on Windows only; for macOS start **CI** by hand, or leave it to the rehearsal, which then runs the Mac tests itself); date the version's CHANGELOG section; run **Release** by hand with the version (rehearsal) and check it is green.
2. Fast-forward `main` to `dev`, push, CI green on `main`.
3. `git tag -a <tag> -m "<tag>"` on `main`, `git push origin <tag>`.
4. The workflow publishes the release (marked latest for a plain tag only).
