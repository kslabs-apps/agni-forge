---
type: Plan
title: Progress
description: "Agni Forge's checkpoint: current cycle, verified automated checks, and open items."
tags: [plan, progress]
---

# Progress

## Self-test on the Windows runner: a Command Prompt has no prompt mark (2026-12-16 night, `dev`)

- **Cause (`FG-030`):** step `upgrade` waited for the prompt mark of 0.5.0's restored Command Prompt, which never sends one (`FG-024`). The fault was in the self-test; closing and updating go by the shell's child processes and were right.
- **Also made safe before it fails:** the theme step measures colours where their fade ends (it failed now and then when few frames were drawn), the size step waits for the new size, and the `command-prompt` step compares a wrapped line without its blanks and tries the update question there.
- **Verified (macOS):** the Mac self-test twice (PASS, the focus never moved), Rust tests and clippy with and without `ks-selftest`, clippy for `x86_64-pc-windows-gnu`, web, script and language checks. The interface's steps also ran against a simulated Windows backend in a headless Chromium (throwaway, not in the repository): the old code fails there as on the runner, the new code passes. The PowerShell delete steps were not part of that.
- **Not verified:** anything on a real Windows system, including the new Windows test of the idle rule in `pty.rs`.
- **Open:** `FG-031`, an idle Git Bash tab counts as running a command.
- **Next step:** one CI run of `dev` on `windows-2025`; if it passes, merge pull request 1.

## Rename, workflow alignment and privacy scrub verified (2026-12-16, `dev`)

- **Display rename & Windows migration (`FG-029`):** verified **Agni Forge** / **Agni Forge DEV** across UI, locales, manifests, macOS `Info.plist`/strings, Rust updater (`updates.rs`), and specs, with `com.ks.forge` (`com.ks.forge.dev`), `ks-forge` binary, WiX upgrade code, and `KSForge` Explorer key preserved. Verified PROD-only `NSIS_HOOK_PREINSTALL` in `desktop/windows/hooks.nsh` (checks running `ks-forge.exe`, runs `$LOCALAPPDATA\KS Forge\uninstall.exe /S _?=$LOCALAPPDATA\KS Forge` only when registered and present there, never touches DEV or `com.ks.forge` data). Also verified `FG-028` (running-command prompt on update), `ARC-005` (`self-test.md`, `selftest-required.json`), and `FG-026` (signed Mac in-place update) are recorded cleanly.
- **Workflow alignment & trunk CI:** aligned `.github/workflows/release.yml` and `.github/workflows/ks-utility-bump.yml` to `kslabs-apps/ks-utility/...@release`, added the `approve` job (`tauri-app-release-approve.yml@release`), set `environment: production` (for non-rehearsal runs) on `mac`, switched `publish` to `secrets: inherit`, and verified `.github/workflows/ci.yml` runs only on `main` pushes and pull requests (Windows only; macOS on `workflow_dispatch` only).
- **Verified (macOS local):** YAML load on all 4 workflows; `node ../ks-utility/typescript/tools/suite-check.mjs .` (`ks-suite-check: OK.`); `node --test scripts/test/` (44 pass); `cd shared && npm run build && npm test && npm run test:lang` (126 pass, 1 Windows-only skipped, `Language files: OK.`); `cargo test` (default and `--features ks-selftest`); `cargo clippy --all-targets -- -D warnings` (default and `--features ks-selftest`); `cargo check --target x86_64-pc-windows-gnu`; `privacy-scan.sh` clean.
- **Note on local `suite-check` pin:** `shared/node_modules/ks-utility` is pinned at pre-tag commit `6fd6f9c` (which checks for `@main`); the orchestrator moves `package.json` and `Cargo.toml` pins to `v0.32.0` once tagged.
- **Not run here:** real Windows upgrade (`fg-checks.ps1 -UpgradeFrom ... -UpgradeTo ...`, `FG-029`), real Mac released-build in-app update (`FG-026`), `KS_TEST_REAL_OPEN=1`, and live GitHub Actions workflow runs.
- **Next step:** Orchestrator moves the `ks-utility` pin in `shared/package.json` and `shared/src-tauri/Cargo.toml` (+ lockfiles) to the `v0.32.0` tag and merges `dev` to `main`.

## v0.5.0 released for macOS and Windows (2026-12-16 05:30 IST, `6b7cf59`, run 49660939599)

- **Full Disk Access survives an update (D52):** two signed DEV builds (0.4.2 `e1226ce`, then 0.5.0 `6b7cf59`) have the same designated requirement and different cdhash. The owner granted access to the first by hand; the second replaced it in place and read `~/Downloads` with no new grant (an automatic check run inside the app). Not done: the ad hoc baseline (step 8 of [Mac signing](mac-signing.md)) and an in-app update between two signed builds (a DEV build refuses in-app updates).
- **Windows laptop:** `fg-checks.ps1` 0 failed on the same 0.5.0 DEV build. CI 49658274213 green on both systems.
- **Public files checked:** SHA-256, attestations, and the Mac app's signature (`com.ks.forge`, suite certificate).
- **Release run:** needed five attempts. The tag was pushed before `main` had moved (the check refused it; `main` was then fast-forwarded, the tag never moved); twice no Mac runner took a job; a draft re-run failed on the run's own leftover `release-files` artifact, deleted with the owner's yes.
- **Open:** the in-app update from 0.4.1 to 0.5.0 on the owner's computers (macOS asks for the grant once more, as expected).

## 0.5.0 DEV passes on Windows and builds on Mac (2026-12-16, `2bc6e1e`, run 49652701514)

- **Windows laptop (real Windows 11, Windows PowerShell 5.1):** `fg-checks.ps1` 0 failed: silent install beside the released app, self-test PASS (delete flow with the real Recycle Bin, Hindi and light theme, narrow pane), released app's data unchanged. The first try on `e3709e4` found FG-025.
- **GitHub:** the Release rehearsal's Windows job (PowerShell 7 and Windows PowerShell) and Mac job passed. Nothing published.
- **Found by the self-test on Windows and fixed:** FG-022 raw `\\?\` path, FG-023 blanks after erased text, FG-025 long command cut off. **Open:** FG-024, Command Prompt has no shell integration, so no delete confirmation there (later the same day: Settings says so on Windows, owner choice).
- **Not checked:** Move to Recycle Bin for network and WSL folders (the path conversion is in place, not run on a real one); PowerShell 7 on the laptop (not installed there); a Mac build signed with the suite certificate (no certificate yet).
- **Before the 0.5.0 release:** done by the owner: certificate and two secrets ([Mac signing](mac-signing.md)), Hindi review (two texts changed), FG-024 choice. All done; released the same day.

## FG-018 to FG-021: the self-test proves the delete flow in the real app (2026-12-16, local macOS DEV build, ks-utility v0.31.2)

- **What runs:** `shared/src/lib/selftestDelete.ts`, called last by `selftest.ts`, drives the real window and real shell with DOM events (keydown, paste, click on the dialog's buttons; no computer use): a failed split-path delete shows the drop-down ("Keep as typed" first and selected), picking the delete row only types; Enter opens the confirmation with Cancel focused (`document.activeElement`) and the right counts; Cancel and Escape leave the folder and the line, and the shell ran nothing; Move to Trash through the app's command; Delete permanently removes only the target (its sibling stays); a paste of ` ; rm -rf <target>` plus a line break, after a suggestion, is refused with the message (the terminal's wrapped-paste mode is switched off for the step: the form of a shell that does not ask for it, as on Windows consoles); "Also confirm deletes I type" off runs a typed delete, on asks (set back); the autocomplete popup and the drop-down stay inside a 138 px pane; in Hindi and the light theme the dialog and drop-down have no scroll/client overflow and no English text from the language file (language and theme set back). macOS: zsh and bash; Windows (not run here): PowerShell and cmd, same steps with their own delete words.
- **Safety:** `selftest_fs.rs` makes ONE random-named folder under the temp folder; `delete_plan` and `delete_trash` refuse anything not strictly inside it while the self-test runs (canonical path; a symlink leading out, `..`, the folder itself and a longer sibling name are refused; unit-tested), and refuse everything before the sandbox exists. Every `selftest_*` command refuses outside self-test mode. Rust removes the sandbox when it reports, a failure too, and takes its own items out of the macOS Trash by their exact names (each carries the run's random id); a leftover fails the run. **On Windows the Recycle Bin items stay** (one per Windows shell, named with the random id) and are named in the result line. The self-test's settings and now also its session, history and updater files are in a temporary folder removed with the result (before, `session.json` and history of the DEV data folder were written): the DEV `settings.json`, `session.json` and `history.jsonl` hash the same before and after.
- **Defects found and fixed (small, clear):** FG-019 autocomplete never ran at macOS zsh and bash prompts (`pty.rs`: zle and readline turn echo off; only echo off with ICANON on is a password prompt); FG-020 a late suggestion appeared over the drop-down (`app.ts`); FG-021 the drop-down opened below the cursor even at the bottom of a pane and was cut off (`acLayout.ts`, `AutocompleteOverlay.tsx`).
- **Bite test (local, restored):** guard `refuse` changed to `allow`: self-test FAIL at "paste refused message"; `guardWrite` made to always allow: FAIL at "delete confirmation".
- **Checks:** `npm run build`, `npm test` (107), `test:lang`, `cargo test`, `cargo clippy -D warnings`, `node --test scripts/test/` (31), suite-check OK. DEV app rebuilt and installed to `~/Applications/aiDevTest/`; self-test PASS 3 of 3, about 24 s each (before: about 13 s).
- **Not proven at that time (Windows: see the entry above):** the real GUI paste route is a constructed paste event (the same listener) and the paste step turns wrapped paste off by writing to the terminal; the macOS Trash was checked through the app's own cleanup count (the shell may not list `~/.Trash`).

## Local Mac DEV build of 0.5.0 from `3d45564` (2026-12-16; local build, NOT CI's: the CI `mac` job for run 49631697744 never ran)

Built locally like the `mac` job (DEV config, `set-version v0.5.0`, ad hoc signature, files restored), `check-bundle.sh` and `verify-signed.sh` (ad hoc) OK, installed with `install-dev-mac.sh` to `~/Applications/aiDevTest/` (bundle `com.ks.forge.dev`, data `com.ks.forge.dev`, separate from `com.ks.forge`; released app untouched).

- **PASS:** build; check-bundle (5 keys, en and hi); ad hoc sign and verify; DEV identity and data folder; `node scripts/selftest.mjs` (includes FG-010 "two panes fill the content area"); `npm test` (104 pass, 1 skipped), `test:lang`, `cargo test delete` (unit level: fix-it rows, Cancel/trash/guard logic, paste gate, typed-delete setting, popup width, privacy text); the OS call `trashItemAtURL` moves a TEST folder to the Trash (run separately in Swift, not through the app).
- **FAIL:** none seen.
- **NOT RUN (in the running app):** drop-down with "Keep as typed" first in the window, confirmation opens with Cancel focused, Cancel runs nothing, the app's Move to Trash button, Delete permanently, refused paste message in the window, "Also confirm deletes I type" in the Settings window, popup in a narrow pane, Hindi and light theme visual check, zsh and bash in the window. Reason: the WebView is not painted in the background and computer-use clicks on the DEV window were refused ("user interrupt"); no focus was taken. No in-app test hook covers these.

## FG-011 to FG-015: fix-it drop-down, delete confirmation, macOS folder help, autocomplete fixes (2026-12-15, branch `feat/fg-delete-confirm-folder-help`)

- **Built (owner decisions D50, D51, D52 without signing):** drop-down of every reading for `grep` and delete commands (FG-011); delete confirmation with Cancel / Move to Trash (Recycle Bin) / Delete permanently, bounded counting, setting `confirmTypedDeletes` (FG-012, `delete.rs`, `deleteCommand.ts`, `deleteReview.ts`); macOS purpose strings (en, hi), privacy bar, one-time Full Disk Access tip (FG-013); PowerShell row tag and `\` separator (FG-014); popup fits narrow panes (FG-015).
- **Verified here (macOS, automated only):** `npm run build`, `npm test`, `npm run test:lang`, `node --test scripts/test/`, `cargo test`, `cargo clippy -D warnings`, suite-check. The Windows `trash_item` (`SHFileOperationW`) was type-checked in a stand-alone crate for `x86_64-pc-windows-msvc`, not built with the app.
- **Review fixes (FG-012):** the confirmation cannot be bypassed once a suggested delete is typed: `Session.write` asks `PaneGate` (`deleteGuard.ts`) about everything written as input, and the gate holds any line break, Ctrl+O, paste or broadcast until the line has been read and confirmed; tested as event sequences in `shared/test/deleteGuard.test.ts`.
- **Not verified:** the real Trash on macOS and the Recycle Bin on Windows, the confirmation and drop-down in the running app, the privacy bar against a real TCC denial, the purpose strings in a built `.app`, Hindi layout of the new text.

## FG-009: names with spaces in autocomplete, split-path hint (2026-12-15)

- Autocomplete offers a name with a space or special character escaped and quoted (zsh, bash) or quoted only (PowerShell, Command Prompt), completes inside an opened quote and after `\ `; a failed `cd KS Project` shows the quoted command (Tab inserts it, Esc dismisses; never run). Checked by `shared/test/{completer,cmdLexer,spaceFix}.test.ts`, `complete.rs` and the self-test.

## Device test of FG-009 DEV build, run 49446506676 (2026-12-15)

DEV build 0.4.2 from `dbd0d93` (contains FG-009 `ef1a58d` and the lexer follow-up `d9a2a13`); no `SHA256SUMS` was in the run's `mac`/`windows` artifacts (the publish job makes it), so the installers were hashed locally and on the laptop only (Windows setup SHA-256 `dff60bca...a422`, equal on both).

- **Mac (DEV app in `~/Applications/aiDevTest`):** self-test PASS. Checks 1, 2, 3, 5 NOT RUN: computer-use clicks were refused ("user interrupt") on the DEV window, so no GUI step was done and no step screenshots exist.
- **Windows laptop (Windows test laptop), per-user DEV setup:** `fg-checks.ps1` PASS (silent install, DEV identity, self-test PASS, production data unchanged). Interactive checks by a scripted Session 1 task (SendKeys, window screenshots, DEV data folder only, test folder `C:\ks-windows-test\forge\KS Project`):
  - 1 install and launch: PASS. Language Hindi (set in the DEV `settings.json`, not through the drop-down) and English: PASS. Dark theme: PASS (a Light screenshot was taken once, not checked again). The Settings drop-downs themselves: NOT RUN.
  - 2 zsh rows `KS\ Project/` and `"KS Project"/`: NOT RUN (zsh is Mac only).
  - 3 `cd KS Project` fails and the "Did you mean" bar appears, Tab inserts `cd 'KS Project'` without running: PASS in PowerShell (English and Hindi). Enter then works: shell run by the script, bar behaviour PASS. In Command Prompt `cd KS Project` succeeds on its own, so no bar: expected, n/a.
  - 4 PowerShell: one path row `'KS Project/'` PASS; `cd 'KS Project\'` works PASS; `C:\Program Files (x86)\` completes (rows listed, `cd` works) PASS. Command Prompt: no popup rows appeared; Tab completes to `cd "KS Project"` (works) PASS for the result, the one-row popup NOT VERIFIED.
  - 5 Hindi: hint bar ("क्या आपका मतलब यह था", "Tab से डालें · Esc बंद करें") and the row tag ("उद्धरण चिह्न में") in Hindi, nothing cut off in the bar: PASS. Hindi Settings menu: PASS.
- **Defects seen (not fixed here):** (a) the PowerShell row `'KS Project/'` is tagged "in double quotes" although it is single-quoted, and uses `/` not `\` on Windows; (b) long names in the `C:\Program Files (x86)\` popup are cut with an ellipsis (width), fine but not Hindi-checked; (c) the autocomplete popup is cut at the pane edge when a pane is narrow (seen in the first run).
- **Layout bug (owner confirmed on Mac and Windows; another agent fixes it as FG-010, code not touched here):** after a first launch the restored session `session.json` (left in the DEV data folder by the self-test: 3 panes) drew the second and third panes floating and clipped at the lower right, also after resizing the window. With `session.json` deleted the launch was clean. Screenshots: `/private/tmp/claude-501/s/182037840222/scratchpad/forge-dev/shots-mac/launch-clipped-pane.png`, Windows `.../shots-win-run3/fg-en-powershell-forge-night-01b-after-resize.png` (clipped) and `.../shots-win/` (clean runs).
- Not verified: Mac GUI checks, zsh rows, new-tab layout recapture, cmd popup, Settings drop-down Language/Theme, update check.

## AST-055 review fixes: `fg-checks.ps1` DEV-only, recipe names (2026-12-15)

- `scripts/windows/fg-checks.ps1` (`FG-008`) is DEV-only: needs `-Setup` (`ks-forge-dev-*-windows-x64-setup.exe`) or `-Exe` equal to `%LOCALAPPDATA%\KS Forge DEV\ks-forge.exe`, checks ProductName `KS Forge DEV` and the `KSForgeDev` Explorer entry, stops only a process whose exact path is that exe, and no longer copies, deletes or restores production data: it hashes `%APPDATA%\com.ks.forge` and `%LOCALAPPDATA%\com.ks.forge` before and after and FAILs on a change. AST-008 status contract unchanged.
- `recipes.rs` (`FG-007`): Cargo bin and just names use an ASCII-only check; a leading `@` is refused everywhere.
- Verified here: `cargo test` (38 + 1 + 2), `cargo clippy -D warnings`, `node --test scripts/test/` (10). Not verified: the PowerShell script was not parsed or run (no PowerShell on this Mac; the Windows laptop slot is not assigned).

## v0.4.0 candidate — Phase 2–5 Polish: Command Blocks, Snap Layouts, WSL UNC & Full `session.json` v2 Restore (2026-12-13)

- **Command Blocks & Error Jump (`BlockBar.tsx`, `blocks.ts`, `session.ts`, `diagnostics.ts`, `FilePreview.tsx`):**
  - Added **Copy Command** action in `BlockBar.tsx` alongside Copy Output, Re-run, and Save as Workflow, plus clickable failed-status error jump.
  - Implemented **Block Fold/Collapse** honoring `commandBlockFoldThreshold` (default `80` lines, configurable in Settings > Workflows & Tree, `0` disables auto-fold), with collapsed preview summary, expand/collapse toggle, gutter/overview-ruler fold indicator, and clean prompt/block jumping across folded blocks.
  - Upgraded `prevError` / `nextError` to scan full output blocks (up to 4,000 sampled lines), track multiple diagnostic/error anchor lines (`errorAnchors`) inside failed blocks, and step reliably forward/backward even near clamped scrollback bottoms; expanded `diagnostics.ts` to match TypeScript paren diagnostics (`src/App.tsx(42,10)`) and WSL UNC paths (`\\wsl.localhost\...`) with `Cmd+Click`/`Ctrl+Click` opening `FilePreview` scrolled to the exact target line.
- **Windows 11 Snap Layouts & WSL UNC Hardening (`desktop/windows/src/platform.rs`, `fs_tree.rs`, `fs_search.rs`, `git_status.rs`):**
  - Implemented native `WM_NCHITTEST` subclassing (`SetWindowSubclass` on parent + WebView2 child HWNDs, `HTTRANSPARENT` child forwarding -> `HTMAXBUTTON` on parent, `WM_NCLBUTTONDOWN`/`WM_NCLBUTTONUP` `SC_MAXIMIZE`/`SC_RESTORE` handling) strictly under `#[cfg(windows)]` with live DOM rect reporting from `TabBar.tsx` and DPI-aware fallback geometry.
  - Hardened UNC / WSL paths (`\\wsl.localhost\...`, `\\wsl$\...`, `//wsl.localhost/...`, `\\?\UNC\...`) in `fs_tree.rs` (`normalize_fs_path`, `is_unc_server_only`, `is_fs_root`, `list_dir`, `read_preview`, `create_entry`, `rename_entry`, `delete_entry`, `paths_exist`), `fs_search.rs`, `git_status.rs`, `virtualTree.ts`, and `folderFromOsc7` (`text.ts`).
- **`session.json` v2 Full Window Bounds & State Restore (`session_store.rs`, `layoutStore.ts`, `wins.rs`, `app.ts`):**
  - Extended `session.json` `version: 2` (backwards-compatible with `v1`) to persist and restore normal window frame bounds (`x`, `y`, `width`, `height`), `maximized`, and `fullscreen` flags clamped safely to active monitor work-area geometry (guarding against disconnected monitors and Windows `-32000` minimized coords), alongside sidebar visibility, width, and pinned root.
- **Verification & Open Items:**
  - All local macOS automated gates passing (`cargo test` 37+1, `cargo clippy`, `npm run build`, `npm test` 48, `npm run test:lang`, `node --test scripts/test/` 8, `suite-check.mjs`), plus macOS `.app` `node scripts/selftest.mjs` (`KS_FORGE_SELFTEST PASS`, `renderer=webgl`, `startup-to-prompt=465ms`, `million-lines=2904ms`, `blocks, diagnostics, v2 bounds and 10+ tab WebGL pooling ok`; fixed `jumpError` bottom-buffer lookup, wrapped-line error scanning, and `Panes.tsx` visible-only WebGL pool acquisition).
- **Verified DEV device pass (`0.4.0-dev+9be8fba`, run `49203250486`, 2026-12-14 09:03 IST):**
  - **macOS (`arm64`):** `KS Forge DEV.app` (`ks-forge-dev-0.4.0-dev+9be8fba-macos-arm64.dmg`) passed `node scripts/selftest.mjs` (`KS_FORGE_SELFTEST PASS`, `startup-to-prompt=659ms`, `million-lines=2920ms`, `blocks, diagnostics, v2 bounds and 10+ tab WebGL pooling ok`).
  - **Windows hands-on pass: 2026-12-14** (`Windows test laptop`): `ks-forge-dev-0.4.0-dev+9be8fba-windows-x64-setup.exe` passed silent `/S` install, `HKCU:\Software\Classes\Directory\shell\KSForgeDev\command`, Uninstall registry entry `KS Forge DEV (0.4.0)`, interactive Session 1 screenshots in Dark EN (`forge-night`) and Light HI (`forge-day` — `प्रोजेक्ट फ़ाइलें फ़िल्टर करें...`) archived in `ks-suite-private`, and clean `/S` uninstall (`FORGE_DEV_STILL_EXISTS=False`, `KS StreamFlix Server` untouched). Windows Beta dropped.

## v0.3.0 candidate — Phase 0 (Pre-Flight) + Phase 1 (Project Folder Tree & Quick Preview) + Next-Major Foundations (2026-12-13)

- **Branch reconciliation & `ks-utility` pin:** Rebased local `dev` cleanly onto `origin/dev` (linear history, 0 conflicts) and updated `ks-utility` pin to `v0.27.0` (`f895c58f`). Note: `Cargo.lock` is locked to `v0.27.0`; `shared/package-lock.json` requires running `npm install` outside sandbox before CI (`npm ci`).
- **Suite conformance:** Added `specs/issues.md` (7-column ledger, prefix `FG`), `specs/budgets.json`, `specs/progress.md`, and 9-section English & Hindi user guides (`README.md` and `README.hi.md`).
- **Phase 0 performance foundation:**
  - LRU **WebGL Context Pooling** (`webglPool.ts`, max 6 active `WebglAddon` instances across panes).
  - **PTY output micro-batching** (`pty.rs`: 0 ms latency for interactive reads `< 4 KiB`, burst coalescing up to `256 KiB` over `4 ms`).
  - `React.lazy` code-splitting for heavy overlays (`SettingsView`, `FilePreview`, `WorkflowEditor` in `App.tsx`).
- **Phase 1 Project Folder Tree View & Quick Preview:**
  - Added owner-approved Rust crates (D2) `notify` (`8.2.2`, MIT/Apache-2.0) and `ignore` (`0.4.35`, MIT/Unlicense), zero new npm packages.
  - `fs_tree.rs`: lazy single-directory reader, 500-entry pagination for large directories (`> 2,000` children), symlink-loop safety, `1 MB` text / `2 MB` image (including SVG) / binary+SHA-256 preview reader, path-traversal-safe CRUD, and platform-delegated `reveal_in_file_manager` (`desktop/mac/src/platform.rs` `open -R`, `desktop/windows/src/platform.rs` `explorer.exe /select,`).
  - `fs_search.rs`: cancellable streaming `ignore`-based fuzzy file search over Tauri `Channel` (nested `.gitignore`, skips `.git`/heavy build dirs, capped at 500 ranked hits).
  - `fs_watch.rs`: debounced (`250 ms`) `notify` watcher for root + expanded directories + `.git` and `settings.json` / `workflows.json` (zero idle polling; pauses when sidebar is closed or window unfocused).
  - `git_status.rs`: `git status --porcelain=v2 -z --branch --untracked-files=normal` parser with 5 s timeout, branch/ahead-behind metadata, and parent-folder badge propagation.
  - React UI: `virtualTree.ts` (`O(viewport)` slicing tested on 50k nodes), `syntaxTint.ts`, `FileSidebar.tsx`, `FileTree.tsx` (keyboard navigation, drag-to-terminal, hover `cd`/insert, responsive drawer `> 840 px` docked / `≤ 840 px` slide-over), `FilePreview.tsx` (line numbers, line jump, copy snippet, image/binary preview).
- **Pre-existing reconciled working tree (also verified & passing):** DEV-variant build setup (`tauri.dev.conf.json`, `icons-dev/`, Windows NSIS DEV hooks) plus initial implementations of Phase 2–4 features (Command Blocks, Diagnostics, Automated Workflows, Intelligent Autocomplete, Command Composer, Multi-Pane Search, Broadcast Input, Undo Close Tab, Named Workspaces).
- **Verified DEV device pass (`0.3.0-dev+aca21ce`, run `49117059435`, 2026-12-13 19:22 IST):**
  - **macOS (`arm64`):** `KS Forge DEV.app` (`ks-forge-dev-0.3.0-dev+aca21ce-macos-arm64.dmg`) passed `node scripts/selftest.mjs` (`KS_FORGE_SELFTEST PASS`, `renderer=webgl`, `startup-to-prompt=452ms`, `million-lines=2851ms`, `tree, workflows and autocomplete ok`).
  - **Windows 11 (`Windows test laptop`):** `ks-forge-dev-0.3.0-dev+aca21ce-windows-x64-setup.exe` passed silent `/S` install, `HKCU:\Software\Classes\Directory\shell\KSForgeDev\command`, Uninstall registry entry `KS Forge DEV (0.3.0)`, interactive Session 1 screenshots in EN Dark (`forge-night`) and HI Light (`forge-day`) confirming `FG-001`–`FG-003` (zero PowerShell startup errors, docked folder sidebar without prompt overlap, clean Devanagari Hindi), and clean `/S` uninstall.

## Previous Production Release

- **v0.2.3** (2026-11-27, macOS + Windows Beta, `ks-utility` `v0.18.4`).
