# Changelog

All notable changes to Agni Forge, named KS Forge up to 0.5.0. Versions follow [SemVer](https://semver.org/); the version comes from the git tag.

## [Unreleased]

## [0.9.1] - 2027-01-02

- **Stronger project workflow safety (FG-040):** before running a project workflow, the trust and warning prompts now show the full execution plan (all steps, splits, and working directories), bind trust to that plan's fingerprint so edited workflow files ask again, check every step for destructive commands, require trust for multi-step project inserts, and refuse line breaks when inserting into a prompt.
- **Preserves `ignorespace` history privacy (FG-041):** commands starting with a space or tab are no longer trimmed from the front before history recording, so secret commands prefixed with whitespace stay out of saved history.
- **Signed shell-integration marks (FG-042):** integrated PTY spawns attach a random 128-bit `KSF_NONCE` (non-overridable from profile env); all four shell integration scripts copy it into a non-exported variable and clear `KSF_NONCE` from child environments, preventing output from forging `OSC 133` / `OSC 633;E` command blocks or history entries.
- **Safer workspace switching (FG-043):** switching to a named workspace now asks for confirmation when any open tab still has a running command.
- **Bounded PTY output flow control (FG-044):** added a `4 MiB` unacknowledged byte window between the PTY reader and WebView with immediate unblock on close/kill so heavy output bursts cannot overwhelm the UI.
- **Local terminal query responses (FG-045):** synthetic terminal query replies (CSI DA/DSR/CPR and OSC color responses) are no longer broadcast to sibling panes during Broadcast Input.
- **No leaked PTY on mid-spawn close (FG-046):** closing a tab while its shell is still starting now kills the spawned PTY immediately and drops late callbacks.
- **Offline issue ledger:** added the opt-out local fault journal and Settings controls (English and Hindi), wired to real filesystem/PTY fault callers with no network upload.
- **Own-computer release builds (`D121`):** added `release-build.json` and wired `.github/workflows/release.yml` so releases default to building on our own M5 Mac and Windows PC (`KS_BUILD_PLACE=own`), with zero GitHub compile jobs by default and `own-release-publish.yml` verifying, signing, and publishing the draft.
- Updated `ks-utility` to `v0.44.4`.

## [0.9.0] - 2027-01-01

- **Offline command cheat-sheet:** press **Cmd+/** (macOS) or **Ctrl+/** (Windows) to search common shell and git commands offline, in English and Hindi. Use the arrow keys to choose, **Enter** to copy a command, and **Esc** to close.
- **More reliable updates:** updates now retry and resume downloads through the shared updater engine, fall back to the mirror address when the primary one cannot be reached, and show a temporarily busy status instead of failing on rate limits.
- **Smaller macOS download:** the Mac disk image now uses tighter LZMA compression (`ULMO`).
- Updated `ks-utility` to `v0.42.1`.

## [0.8.0] - 2026-12-25

- **Run a command in a new tab:** open a command directly in a new tab via `--cmd <program> <arguments…>` (Windows) or a `.command` file (macOS). Arguments stay separate, quarantined `.command` files open their folder instead of running, and the tab stays open to show the exit status.
- **Smoother typing and pasting:** typing and large pastes no longer hold up the window.
- Updated `ks-utility` to `v0.36.0` (includes `v0.35.0` updater CDN fallback when the primary address fails and temporarily-busy status instead of failing on rate limits).

## [0.7.0] - 2026-12-20

- **Updates you control:** automatic checks are now off until you turn them on in Settings, and run at most once every 3 days. When there is a new version, a window shows what is new and you choose **Install** or **Not now**. The daily check of older versions is not carried over.
- **Safer updates:** every update must carry the KS Labs signature, on Windows too, before it is downloaded and installed.
- **A running command is still safe:** Install asks first when a command runs in any window, and asks again after the download if one was started meanwhile.
- **Install always ends the app (FG-039):** once an update is handed over, the app saves and closes even if saving fails or hangs, so the new version can replace it (a Mac waits for that for two minutes). On Windows it closes at once, not after a second.
- Moved `ks-utility` to `v0.33.1`.

## [0.6.1] - 2026-12-18

*(Supersedes unpublished `v0.6.0`, which was tagged but never released; these notes cover everything it held.)*

- **Your language stays as you chose it (FG-038):** in rare cases, choosing English went back to Hindi a moment later (or another setting or workflow went back to its previous value), because a window took its own save, coming back late, for a change made in another window.
- **New name: Agni Forge (FG-029).** KS Forge is now called Agni Forge. Your settings, themes, profiles, history and open tabs stay, and so do the macOS permissions you gave.
- **Install this version once by hand.** KS Forge 0.5.0 and older look for updates at the old address, so they do not find it. Later versions update themselves again.
- **On a Mac:** drag Agni Forge into Applications and open it. Once it has opened, delete the old **KS Forge** app from Applications.
- **On Windows:** the installer removes the old KS Forge (program, shortcuts and its entry under Installed apps) and keeps your settings. If KS Forge is open, it asks to close it first. If you had installed it in a folder of your own choice, uninstall **KS Forge** yourself under Settings > Apps > Installed apps. A taskbar pin has to be made again.
- **Updates ask before they stop a command (FG-028):** when a command is still running in any window, **Download and install** and **Retry** ask first. **Cancel** is the default and leaves everything as it is; if a command starts during the download, the app asks again before it installs.
- **Windows: no needless delete question (FG-032):** a harmless command is no longer held back for review after a longer, wrapped command was erased from the same line.
- **Very narrow panes (FG-033):** the autocomplete popup and the fix-it drop-down stay inside the pane.
- **Windows PowerShell draws long commands in place (FG-034):** after a command that ended exactly at the right edge, the next long one could be drawn twice.
- **Git Bash on Windows (FG-031):** closing an idle Git Bash tab no longer asks about a running program. It still asks when one runs, also in the background.
- **Quick splits (FG-035):** a shell in a pane that was split again right away now knows its real width.
- **Settings stay as you set them (FG-036):** a setting changed a moment ago could, in rare cases, go back to its old value.
- **Settings in a small window (FG-027):** the section list moves above the page, as it was meant to, and the Close button is always reachable.
- **Mac updates install in place (FG-026):** **Download and install** now checks the release's signature, replaces Agni Forge and opens it again with your windows and tabs, without the "Apple could not verify" warning or dragging the app. An update that cannot be verified is refused and the installed app stays as it is. If a new version does not start, the previous one comes back by itself, and **Retry** installs the update again when you want. Windows updates work as before.

## [0.5.0] - 2026-12-16

- **Delete confirmation on Windows (FG-022, FG-023):** it shows a normal folder path, still names the folder after you correct a typing mistake in PowerShell, and Move to Recycle Bin handles network and WSL folders. The fix-it drop-down shows a long command in full (FG-025). Works in PowerShell 7 and Windows PowerShell; Command Prompt has no shell integration, so it offers no autocomplete popup, fix-it drop-down or delete confirmation there, and Settings now says so on Windows (FG-024).
- **Autocomplete works at macOS prompts again (FG-019, FG-020, FG-021):** the ghost text and popup never appeared in zsh or bash on macOS (the password-prompt guard mistook the shell's own line editor for a password prompt). Also, a suggestion for a command that had already finished no longer appears over the "Did you mean" drop-down, and that drop-down opens above the cursor when there is no room below it.
- **Mac builds signed with one certificate (D52, FG-017):** every Mac build is signed with the suite's self-signed certificate, so macOS keeps the Full Disk Access and folder grants when KS Forge updates itself. The first update from an older, ad hoc build asks for the grant once more. Also (FG-016): purpose strings for removable and network drives (English and Hindi), and the "macOS is blocking this folder" bar no longer appears for system folders or Movies, Music and Pictures.
- **Autocomplete fixes (FG-014, FG-015):** on Windows a PowerShell folder row now ends with `\` instead of `/`, and a single-quoted PowerShell row is tagged "in single quotes" (not "in double quotes"); the autocomplete popup now fits inside a narrow pane instead of being cut off at its edge.
- **Folder-access help on macOS (FG-013):** KS Forge now declares why it reads Desktop, Documents and Downloads (macOS purpose strings in English and Hindi). When a command fails with "Operation not permitted" in one of the folders macOS protects, a "macOS is blocking this folder" bar offers Open Privacy Settings, and Settings shows a one-time Full Disk Access tip.
- **Delete confirmation (FG-012):** accepting a suggested delete and pressing Enter now opens a confirmation first: the folder, its file and folder counts, the first few files, a note that it deletes permanently, and three buttons: Cancel (focused), Move to Trash (Move to Recycle Bin on Windows) and Delete permanently (red). Once KS Forge has typed a suggested delete, nothing that would run the line gets past the confirmation: Enter, Ctrl+J, Ctrl+M, Ctrl+O, a paste or typed text with a line break, input broadcast from another pane, Enter pressed before the line has appeared, or Enter while the confirmation is open. If the line cannot be read, the confirmation says so and asks. Delete permanently lets the shell run the confirmed line exactly as typed (a plain `rmdir` still refuses a folder with files, `sudo` and flags keep their meaning, and the command reaches the history); KS Forge has no permanent delete of its own. If the command changed after the suggestion, or the target cannot be named with certainty (variable, wildcard, several targets or a list separator, command substitution, a delete handed to `xargs` or `find`, another folder, a nested or remote shell, a protected folder such as your home folder), KS Forge says so and offers no Trash; it never refuses your command. Counting is limited in time and entries and never follows links; Move to Trash never falls back to a permanent delete. Deletes behind `sudo -u x`, `time`, `env`, `nice`, `nohup`, `exec`, `xargs`, `find -exec` or after `&&` now get the same drop-down and confirmation. A new switch, Settings, General, "Also confirm deletes I type" (off by default), covers typed `rm -r`, `rmdir`, `del`, `rd` and `Remove-Item` on a folder. English and Hindi.
- **Fix-it hints for `grep` and delete commands (FG-011):** when `grep`, `rm`, `rmdir`, `del`, `rd` or `Remove-Item` fails because a path with spaces was split into words, KS Forge now shows a drop-down of every reading instead of the single "Did you mean" bar. "Keep as typed" comes first and is preselected; delete rows are red and say what they remove. Choosing a row only types text, nothing runs. Other commands keep the single bar. English and Hindi.

- **Split panes fill the window (FG-010):** two or more split panes now tile the whole content area edge to edge, side by side or stacked, and every terminal is sized to its pane with all prompt rows visible. Before, the second pane sat lower and its prompt row was cut off, because a Settings style also applied to the split layout. The self-test now checks the pane geometry and that each terminal fits its pane.

## [0.4.2] - 2026-12-15

- **Autocomplete for names with spaces (FG-009):** a file or folder name with a space or other special character is offered in every form the shell accepts: backslash-escaped (`KS\ Project/`) and double-quoted (`"KS Project"/`) in zsh and bash, quoted only in PowerShell (single quotes) and Command Prompt (double quotes). Typing `cd KS`, `cd KS\ Pro` or `cd "KS` completes `KS Project`, keeping the quote correctly closed. A `~/` prefix stays outside the quotes.
- **Split-path hint:** when a command fails because an unquoted path with spaces was split (`cd KS Project`), KS Forge offers the corrected command (`cd "KS Project"`); Tab puts it in the prompt (it is never run) and Esc dismisses it. English and Hindi.

## [0.4.1] - 2026-12-14

*(Supersedes unpublished `v0.4.0` to pin `ks-utility v0.28.0`.)*

- **Command Blocks & Error Jump:** added Copy Command action in the block bar, collapsible/foldable command blocks honoring `commandBlockFoldThreshold` (with compact output summary and clean jump across folded blocks), multi-anchor `prevError` / `nextError` navigation directly to diagnostic lines inside failed blocks, and expanded `Cmd+Click` / `Ctrl+Click` `file:line:col` diagnostic link matching (including TypeScript `file(line,col)` and WSL UNC paths) opening Quick Preview scrolled to the exact line.
- **Windows 11 Snap Layouts & WSL UNC polish:** added native `WM_NCHITTEST` custom maximize-button hit-testing for Windows 11 Snap Layouts (`desktop/windows/src/platform.rs`) and hardened `\\wsl.localhost\...` / `\\wsl$\...` UNC path normalization, directory listing, file preview, root guards, search, and OSC 7 tracking.
- **Full `session.json` v2 window restore:** persisted and restored window frame bounds, maximized/fullscreen state (safely clamped to active monitor geometry), and sidebar visibility/width/pinned root while keeping `v1` session files backwards-compatible.

## [0.3.0] - 2026-12-13

- **Project Folder Tree & Quick Preview:** collapsible/resizable project sidebar (`Cmd+B` / `Ctrl+Shift+B`), virtualized lazy folder tree with pagination & symlink-loop protection, `.gitignore`-aware streaming file search (`Cmd+Shift+O` / `Ctrl+Shift+O`), event-driven FS watching (`notify`, paused when hidden/unfocused), async Git status badges & branch header, drag-to-terminal path insert, quick `cd`, Reveal in Finder/Explorer, and built-in Quick File Preview with line numbers & syntax tinting.
- **Workflows, Command Blocks & Autocomplete foundations:** parameterized personal & auto-discovered project workflows (folded cleanly under Workflows in English & Hindi), unified command palette, OSC 133 command block bar & clickable `file:line:col` diagnostics, inline ghost autocomplete + popup + optional multi-line composer, multi-pane search, Broadcast Input, Undo Close Tab, and Named Workspaces.
- **Performance & Suite updates:** LRU WebGL context pooling (max 6 active contexts), PTY output micro-batching, lazy-loaded Settings/Preview/Workflow Editor chunks, side-by-side DEV variant support, English & Hindi user guides, and `ks-utility v0.27.0`.

## [0.2.4] - 2026-11-27

DEV build (not released): release notes record the ks-utility version and how each system is signed, and the release attaches SHA256SUMS (ks-utility's publish workflow).

## [0.2.3] - 2026-11-27

- Updates open through ks-utility's installer: the download is marked as coming from the internet and opened; on macOS KS Forge says it now closes and quits after a few seconds (Finder cannot replace a running app), on Windows it quits as the installer starts. Your windows and tabs are saved first.
- Built with ks-utility v0.18.4; every release now runs ks-suite-check, and KS Forge moves to each new ks-utility by itself.

## [0.2.2] - 2026-11-27

- The Windows installer and uninstaller name KS Forge's own icon explicitly, so no build can fall back to a framework icon (KS-Suite "App icons" rule). A test checks every icon file and its sizes.

## [0.2.1] - 2026-11-26

- Built with ks-utility v0.14.0 and its shared Tauri release workflow (tag check, attestations and publishing). No change in the app itself.
- Attestations are now signed by ks-utility's publish workflow: `gh attestation verify <file> -R kslabs-apps/agni-forge --signer-workflow kslabs-apps/ks-utility/.github/workflows/tauri-app-release-publish.yml`.

## [0.2.0] - 2026-11-26

Each system's own build. This is also the bridge release: from here on macOS and Windows can release separately (`mac-v…`, `windows-v…`), and the app finds its own system's newest version.

**Install this version by hand once:** the project moved to github.com/kslabs-apps/agni-forge, and v0.1.0 only trusts downloads from the old address, so it cannot update itself to this version.

- Several windows (⌘N / Ctrl+Shift+N), each with its own tabs; Quit asks once about running programs.
- Windows, tabs, splits and folders come back at the next start (setting: Reopen windows and tabs).
- `-d <folder>` and `-p <profile>` on the command line.
- macOS: a full menu bar in English or Hindi that shows your own shortcuts; a Dock menu with New Window, New Tab and each profile; Finder services "New KS Forge Tab/Window Here"; folders opened with KS Forge or dropped on its Dock icon open a tab; Secure Keyboard Entry; left or right Option key as Meta.
- Windows: tabs in the title bar with the window buttons; Ctrl+C copies selected text and Ctrl+V pastes; closing a tab with a running program asks first; "Open in KS Forge" in File Explorer; a second launch opens a tab in the running app; a taskbar jump list with New window and each profile; "Run as administrator" profiles; WSL starts in your Linux home folder.
- Both: see-through background with blur; a notification when a long command finishes in the background; screen reader support (follows VoiceOver, Narrator or NVDA); files dropped on a pane type their paths; a "Starting …" hint while a shell starts; reduced motion and high-contrast colours honoured.
- Updates read the release list, so each system gets its own newest version.

## [0.1.0] - 2026-11-24

First release, for testing.

- Tabs: new, close, rename, duplicate, reorder by dragging, icon and colour per tab, middle-click to close.
- Split panes: right and down to any depth, draggable dividers, move focus and resize from the keyboard, zoom a pane, equal sizes.
- Profiles found on this computer (zsh, bash, fish; PowerShell, Windows PowerShell, Command Prompt, Git Bash, WSL), and your own, with folder, arguments, variables, icon, theme and shell integration.
- Ten built-in themes, following the system's light or dark look, theme import and export, accent colour.
- Fonts with ligatures, cursor style, line height, padding.
- Every shortcut changeable, with clashes shown; command palette.
- Find in scrollback, clickable links (Cmd-click / Ctrl-click), copy on select, right-click copy and paste, a warning before pasting several lines or `sudo`.
- Shell integration for zsh, bash, fish and PowerShell: folder for new tabs, jump between commands, failed commands marked.
- Settings screen and a live `settings.json`.
- English and Hindi.
- App updates through ks-utility's shared checker.
