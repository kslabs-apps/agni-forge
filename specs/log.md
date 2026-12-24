---
type: Log
title: Log
description: Dated log of changes to Agni Forge specifications.
tags: [log, changelog]
---

# 2026-12-20

* **Update**: [Issues](issues.md) `FG-039`: after **Install** the app ends whatever the save does, and on Windows at once; [First version plan](plan.md), section 6, says so.

# 2026-12-19

* **Update**: [First version plan](plan.md), section 6: the suite's shared updater (D67, ks-utility `v0.33.0`) replaces the app's own. Automatic checks are off until switched on, the update list on the KS Labs site is asked instead of GitHub, a pop-up shows what is new, and the signature is checked on Windows too. [Settings file](settings-file.md): `autoUpdate` is gone.

# 2026-12-18

* **Update**: [Issues](issues.md) `FG-038`: a window no longer takes its own settings or workflows save, coming back late, for a change from another window (English went back to Hindi).

# 2026-12-16

* **Update**: [Built-in self-test](self-test.md), [Issues](issues.md) `FG-030` (a Command Prompt has no prompt mark to wait for) and `FG-031` (open: an idle Git Bash tab counts as running).
* **Update**: `.github/workflows/release.yml` and `ks-utility-bump.yml`: call `ks-utility` at `@release` with `secrets: inherit`, add `approve` job and `environment: production` on `mac` signing/release runs ([Releasing](release.md)).
* **Update**: [Releasing](release.md): `main` is the one trunk; CI runs on pull requests and on pushes to `main`.
* **Update**: the app is called **Agni Forge** ([Releasing](release.md), "The change of name", [First version plan](plan.md) section 1, [Issues](issues.md) `FG-029`). Older entries here and in [Progress](progress.md) keep the name they were written with.
* **Update**: [First version plan](plan.md) (section 6), [Issues](issues.md) `FG-028`: an update asks before it stops a running command.
* **Add**: [Built-in self-test](self-test.md): the suite's contract (`KS_SELFTEST`, required steps, DEV builds only, no focus), with [Releasing](release.md) on `verify-installer` and the self-test gate; [Issues](issues.md) `FG-027`.
* **Update**: [Releasing](release.md), [First version plan](plan.md) (Packaging): a push starts no macOS job; CI runs on macOS only by hand, and a DEV rehearsal skips its Mac tests only after such a run.
* **Update**: [First version plan](plan.md) (section 6), [Issues](issues.md) `FG-026`, [Dependencies](dependencies.md), [Releasing](release.md): signed Mac updates install in place through ks-utility's `signed-update`, with **Retry** for a version that was put back.
* **Update**: [Progress](progress.md): v0.5.0 released for macOS and Windows; the Full Disk Access grant survives an update between two certificate-signed builds (`FG-017` fixed).
* **Update**: [Issues](issues.md) `FG-024`: Settings says on Windows that Command Prompt has no autocomplete, fix-it or delete confirmation (owner choice); two Hindi texts changed after the owner's review.
* **Update**: [Issues](issues.md) `FG-018` to `FG-021`: the self-test proves the delete flow in the real app (`selftestDelete.ts`, Rust sandbox `selftest_fs.rs`; self-test data now fully in a temporary folder) and found three defects: autocomplete dead at macOS zsh/bash prompts (`pty.rs`), a stale suggestion over the drop-down (`app.ts`), the drop-down cut off at a pane's bottom (`acLayout.ts`). See [Progress](progress.md).
* **Update**: [Mac signing (D52)](mac-signing.md): trust on CI by `sudo -n` with a time limit and removed again, `set-key-partition-list` checked; new manual workflow `mac-signing-check.yml`.
* **Add**: [Mac signing (D52)](mac-signing.md); `scripts/mac/` (certificate import, signing, check, maker) and the signing steps of `release.yml`; [Issues](issues.md) `FG-016` (purpose strings for removable and network volumes, privacy bar no longer claims a block for system Library, Movies, Music, Pictures) and `FG-017` (Mac builds signed ad hoc, privacy grants lost on update).
* **Update**: [Releasing](release.md) Signing section.

# 2026-12-15

* **Update**: [Issues](issues.md) `FG-014`, `FG-015`: PowerShell row tag and Windows `\` separator (`completer.ts`, `shellQuote.ts`), popup geometry fits narrow panes (`acLayout.ts`, `AutocompleteOverlay.tsx`).
* **Update**: [Issues](issues.md) `FG-013`: macOS folder-access help: purpose strings (`desktop/mac/Info.plist`, `en.lproj`, `hi.lproj`), the "macOS is blocking this folder" bar (`privacy.ts`), one-time Full Disk Access tip, setting `fullDiskAccessTipSeen`; owner decision D52 (signing not part of this).
* **Update**: [Issues](issues.md) `FG-012` (architect review): pasted or scripted input that brings its own delete and line break was never read; with "Also confirm deletes I type" on it is now held back with a message. Also read: continued lines, Enter sent before the paste shows, coded Enter keys; only recursive deletes are held back.
* **Update**: [Issues](issues.md) `FG-012` (third review): with the cursor moved back into a suggested delete, Enter could still run it; the gate now asks whenever the cursor is not at the end, and typed deletes are read past the cursor too.
* **Update**: [Issues](issues.md) `FG-012` (second review): a new-prompt mark no longer ends the protection (PowerShell sends it on every redraw), one confirmation at a time across panes, a cleared line or Ctrl+C ends the suggestion, an unknown command given a delete word counts as a delete.
* **Update**: [Issues](issues.md) `FG-012` (review fixes): one gate in front of every write to a pane's shell (`deleteGuard.ts`, `Session.write`), shared command words (`commandWords.ts`), "Delete permanently" runs the person's command in the shell (KS Forge has no permanent delete), a protected folder is asked about, not refused; Hindi strings checked against ks-utility's term list.
* **Update**: [Issues](issues.md) `FG-012`: delete confirmation (`delete.rs`, `deleteCommand.ts`, `deleteReview.ts`, `DeleteConfirmView`), new setting `confirmTypedDeletes` ([Settings file](settings-file.md)); owner decision D51.
* **Update**: [Issues](issues.md) `FG-011`: fix-it hints for `grep` and the delete commands show a drop-down of every reading, "Keep as typed" first (`spaceFix.ts` `splitPathReadings`, `fixRows.ts`, `AutocompleteOverlay.tsx`); owner decision D50.

* **Update**: [Issues](issues.md) `FG-010`: split panes use namespaced classes (`split-row`, `split-column`, `divider-row`, `divider-column` from `layout.ts`) so the Settings `.row` rule no longer centres and shrinks them; `paneLayout.test.ts` and the self-test check that panes tile the content area and each terminal fits its pane.
* **Update**: [Issues](issues.md) `FG-009`: autocomplete quotes or escapes file and folder names with spaces for the active shell (`shellQuote.ts`, `completer.ts`, `cmdLexer.ts`) and a failed split command (`cd KS Project`) offers the quoted command as a one-key hint (`spaceFix.ts`, `AutocompleteOverlay.tsx`); self-test checks both ([Progress](progress.md)).
* **Update**: [Issues](issues.md) `FG-007`, `FG-008`: `fg-checks.ps1` made DEV-only (no production fallback, exact-path stop, production data hashed instead of copied and deleted); recipe names for Cargo bins and just are ASCII-only and a leading `@` is refused ([Progress](progress.md)).

# 2026-12-13

* **Update**: Remaining Phase 2–5 gaps toward `v0.4.0`: added **Copy Command** button, block fold/collapse honoring `commandBlockFoldThreshold` ([Settings file](settings-file.md)), multi-anchor error jump (`prevError` / `nextError`) + `file:line:col` diagnostic links & `FilePreview` line jump, visible-gated WebGL pool acquisition (`Panes.tsx`, `session.ts`), Windows 11 Snap Layouts `WM_NCHITTEST` custom maximize button hit-testing (`desktop/windows/src/platform.rs`), WSL UNC (`\\wsl.localhost\...`) hardening (`fs_tree.rs`, `fs_search.rs`, `git_status.rs`), and full `session.json` v2 window bounds/maximized/fullscreen + monitor-clamped restore (`session_store.rs`, `layoutStore.ts`, `wins.rs`); verified on macOS via `scripts/selftest.mjs`.
* **Verification**: Verified `0.3.0-dev+aca21ce` (DEV run `49117059435`) on real macOS (`arm64`, `selftest` PASS) and Windows 11 (`Windows test laptop`, silent install/uninstall, Explorer context menu, Session 1 EN Dark & HI Light screenshots confirming `FG-001`–`FG-003` fixes). Ready to tag `v0.3.0`.
* **Creation**: [Next major version plan](plan-next-major.md), [Progress](progress.md), [Issues](issues.md) (prefix `FG`), `specs/budgets.json`, and 9-section English/Hindi user guides (`README.md`, `README.hi.md`) added; `ks-utility` pin moved to `v0.27.0`.
* **Update**: Phase 0 & Phase 1 (`v0.3.0`) + reconciled next-major work on `dev`: added owner-approved (D2) Rust crates `notify` (`fs_watch.rs`: 250 ms debounced OS watching for root/expanded dirs, `.git`, `settings.json`, and `workflows.json`, paused when hidden/unfocused) and `ignore` (`fs_search.rs`: cancellable streaming fuzzy search over Tauri `Channel`, capped at 500 hits); documented both in [Dependencies](dependencies.md) and `docs/THIRD_PARTY.md`. Upgraded `fs_tree.rs` (500-entry pagination for large dirs, symlink-loop tests, 1 MB text / SVG image preview, platform-delegated `reveal_in_file_manager`), `git_status.rs` (5 s timeout), `FileTree.tsx`, `FileSidebar.tsx`, `FilePreview.tsx` (copy snippet), WebGL Context Pooling (`webglPool.ts`), PTY micro-batching (`pty.rs`), lazy overlays (`App.tsx`), plus reconciled DEV-variant setup and Phase 2–4 foundations. [Settings file](settings-file.md) updated (`sidebarVisible` and productivity keys).

# 2026-11-27

* **Update**: [Releasing](release.md): "DEV, test, approval, production" replaces "build, test, release, no waiting": DEV builds are rehearsals on `dev`; a production tag needs the owner's explicit approval per platform; a new ks-utility only moves the pin.
* **Update**: `v0.2.3` released on ks-utility v0.18.4 (updates through ks-utility's installer, ks-suite-check, workflows at `@main`, the bump workflow on `main`).
* **Update**: ks-utility pin moved to v0.18.4 (today's last tag, the owner's "fresh release on latest ks-utility").
* **Update**: ks-utility pin moved to v0.18.3 (bump workflow and Kotlin build fixes; nothing KS Forge uses changed).
* **Update**: ks-utility pin moved to v0.18.1 (a fix to its bump workflow).
* **Update**: ks-utility v0.18.0: pin moved; the release and bump workflows call ks-utility's shared workflows at `@main` (owner's decision: no `@vX` refs to move).
* **Update**: owner's decision: no `KS_WORKFLOWS_TOKEN`; the bump workflow no longer passes it. The calls of ks-utility's workflows move to `@main` once ks-utility's check accepts it.
* **Update**: ks-utility v0.17.0: pin and workflow calls moved; the macOS update result is `macos-closes`, so the shared update store shows that KS Forge now closes; the quit waits `MAC_QUIT_AFTER_MS`.
* **Update**: ks-utility v0.16.0: pin and the `@vX` calls of its shared workflows moved; the bump workflow passes `KS_WORKFLOWS_TOKEN` so automatic moves rewrite those calls too.
* **Update**: ks-utility v0.15.0: pin moved; updates open with `app_update::install::open` (macOS quits after 6 s, Windows at once, session saved first); `ks-utility-bump.yml` added; the release check (`@v0.15.0`) runs ks-suite-check. [Releasing](release.md) updated.
* **Update**: `v0.2.2` released (installer icon named explicitly; icon test).
* **Update**: [Releasing](release.md): icons audited for the suite's "App icons" rule: all our own (no Tauri default); the NSIS installer icon is now named explicitly; an icon test added.
* **Update**: `v0.2.1` released, the first release through ks-utility's shared Tauri workflows; both files verified with `--signer-workflow`.
* **Update**: links to the suite repository now use its new name, `kumasumit/ks-suite`.

# 2026-11-26

* **Update**: ks-utility pin moved to v0.14.0; [Releasing](release.md): the release workflow calls ks-utility's shared Tauri check and publish workflows (attestations signed by ks-utility's publish workflow).
* **Update**: `v0.2.0` released (bridge release, both systems); [Per-platform optimization plan](plan-per-platform.md) marked.
* **Update**: ks-utility pin moved to v0.13.2 (approved Hindi terms only, no code change); [Releasing](release.md): the pin moves to ks-utility's newest tag before each release.
* **Update**: [Releasing](release.md): "Build, test, release, no waiting" (owner's suite rule): tested work is released with the next tag without asking first; hand checks never block a release.
* **Update**: ks-utility pin moved to v0.12.1 (पैनल is no longer an avoided word; it stays right for a panel, and a terminal pane is हिस्सा). No change to KS Forge's texts.
* **Update**: ks-utility pin moved to v0.12.0 (approved Hindi terms; v0.11 added the google-tv and chrome platforms; no code KS Forge uses changed).
* **Update**: Hindi: the owner approved KS Forge's terms (ks-utility v0.12.0) with Pane as हिस्सा instead of पैनल; 13 texts and the landing-page tagline changed; `docs/hindi-review.md` removed.
* **Update**: the repository moved to `kslabs-apps/agni-forge` (owner's account move): git remote, links, the updater's repository and the release notes' attestation command. v0.1.0 copies only trust files from the old address, so they get v0.2.0 by hand once ([Releasing](release.md)).
* **Update**: ks-utility and KS-Suite moved to the GitHub account `kumasumit` (owner confirmed): the ks-utility git dependencies (npm, Cargo, both lock files; same v0.10.1 commit `c1a7afb`) and the links to both. KS Forge itself stays under `kumarsumit17` until it moves.

# 2026-11-25

* **Update**: [Per-platform optimization plan](plan-per-platform.md) and [Releasing](release.md): platform tags again (suite rule changed by the owner): `mac-vX.Y.Z` and `windows-vX.Y.Z` release one system and are not latest; plain `vX.Y.Z` releases both; `v0.2.0` is the bridge release; the updater reads the release list; step 1 built.
* **Update**: ks-utility pin moved to v0.10.1 (no code changes since v0.10.0; adds KS Forge's 13 Hindi terms to the term list, marked owner review).
* **Update**: [Per-platform optimization plan](plan-per-platform.md): versioning follows the suite rule (one `vX.Y.Z` for both builds); the platform-tag option and bridge release are removed; the description now says one version for both builds, each tuned to its OS.
* **Update**: [Per-platform optimization plan](plan-per-platform.md) steps 3 (macOS) and 4 (Windows) built; [Settings file](settings-file.md): `optionAsMeta`, `secureKeyboardEntry`, `ctrlCCopies`, `ctrlVPastes`, `backgroundBlur`, `backgroundOpacity`, `notifyLongCommands`, `screenReaderMode`, `runAsAdmin`; [Dependencies](dependencies.md): tauri-plugin-notification, tauri-plugin-single-instance (Windows), windows (Windows), objc2 crates (macOS), all but the plugins already in the tree.
* **Update**: [Per-platform optimization plan](plan-per-platform.md) step 2 built: several windows, session restore, command-line folder and profile, platform-only Rust in the platform folders. [Settings file](settings-file.md): `restoreSession`.
* **Update**: [Per-platform optimization plan](plan-per-platform.md) approved: one version for both, tabs in the Windows title bar, single instance + notifications + jump list, macOS background blur; Apple silicon and x64 only, unsigned for now.
* **Creation**: [Per-platform optimization plan](plan-per-platform.md) added (draft, waiting for the owner's approval and decisions): audit of the macOS and Windows builds, per-platform items, seven decisions, build order with tests.
* **Update**: `ks-utility` moved from `v0.4.2` to `v0.9.0` (more languages, the translation tools; [ks-utility translation tools](https://github.com/kslabs-apps/ks-utility/blob/main/specs/translating.md)).

# 2026-11-25

* **Update**: [Releasing](release.md): `ks-suite.json`, the app's card on the KS-Suite landing page, added on `dev`; it reaches `main` with the next release.

# 2026-11-24

* **Update**: [Releasing](release.md): the first rehearsal needed the release workflow on `main`, so `main` was fast-forwarded to a green `dev` first.
* **Creation**: [Dependencies](dependencies.md), [Settings file](settings-file.md) and [Releasing](release.md) added with the v0.1.0 build. Dependencies added: tauri, portable-pty, arboard, reqwest (rustls), tokio, futures-util, serde, serde_json, libc, ks-utility v0.4.2 (now v0.9.0); xterm.js 6 with the webgl, fit, search, web-links and unicode11 addons, React, lucide-react, @tauri-apps/api.
* **Update**: [First version plan](plan.md): steps 3 to 5 done; decisions taken while building (own ligature joiner, no window transparency yet, no session restore yet, the self-test).
* **Update**: [First version plan](plan.md): approved by the owner, including the Rust/Tauri exception to the suite's Kotlin rule.
* **Update**: [First version plan](plan.md): the owner chose the name KS Forge (`ks-forge`, `com.ks.forge`); the folder is renamed from `ks-terminal`.
* **Creation**: [First version plan](plan.md) added (draft, waiting for the owner's choice of name and approval of the stack exception).
