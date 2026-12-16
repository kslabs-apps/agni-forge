---
type: Specification
title: Built-in self-test
description: How the DEV build tests itself in its real window, its steps, what keeps it away from the person's own files and focus, and how production builds are proven to hold none of it.
tags: [testing, self-test, ci, release, macos, windows]
---

# Built-in self-test

The suite's contract is ks-utility's [self-test helpers](https://github.com/kslabs-apps/ks-utility/blob/main/specs/self-test.md): `KS_SELFTEST=1`, one `KS_SELFTEST ks-forge PASS|FAIL …` line, exit code, judged by `run-selftest.mjs`. The older name `KS_FORGE_SELFTEST` is still read.

## Where it is

| Part | File |
|---|---|
| Steps in the interface | `shared/src/lib/selftest.ts` (order), `selftestDelete.ts` (delete flow, folder tree, Command Prompt), `selftestUniversal.ts` (the checks every suite app has), `selftestText.ts`, `selftestPanes.ts` (when a shell is ready), `selftestKit.ts` |
| Sandboxes, result, refusals | `shared/src-tauri/src/selftest/mod.rs` |
| The window on macOS | `desktop/mac/src/selftest.rs` |
| Required steps | `selftest-required.json` (macOS), `desktop/windows/selftest-required.json` (Windows). `scripts/test/selftest-gate.test.mjs` keeps them equal to the steps in the code |

## Only in a DEV build

- Rust: the Cargo feature `ks-selftest`, off by default, which also turns on ks-utility's. At run time the bundle identifier must end in `.dev`.
- Interface: `main.tsx` loads it only under `__KS_SELFTEST__`, a constant that `scripts/tauri.mjs` sets with the feature; otherwise the bundler drops the branch and the file.
- `scripts/tauri.mjs` refuses the feature without `tauri.dev.conf.json`.
- `scripts/check-no-selftest.mjs <dist> [program]` fails when the word is in any file of the built interface or in the program. CI runs it on the interface, the release on both.

```bash
cd shared && npm run tauri build -- --bundles app --config src-tauri/tauri.dev.conf.json --features ks-selftest
node shared/node_modules/ks-utility/typescript/tools/run-selftest.mjs "shared/src-tauri/target/release/bundle/macos/Agni Forge DEV.app/Contents/MacOS/ks-forge" --app ks-forge --required selftest-required.json
```

## What it never touches

- **Files:** settings, session and history are in one sandbox folder under the system's temporary folder, deletes happen in a second one, and the shells get an empty home folder (macOS). Rust refuses a delete, a Trash and the folder tree's changes anywhere else, symlinks included. Both sandboxes and the items it put in the macOS Trash are removed before the result is written; a leftover fails the step `cleanup`. Windows' Recycle Bin keeps its items.
- **The focus (macOS):** the app starts as one that cannot be activated and its own requests to come to the front do nothing (tao makes one at every launch, and "do not ignore other apps" has had no effect since macOS 14). The window is behind every other window, takes no clicks and keeps drawing while covered. If the app is ever the active one, the run fails at once with "the app took the focus".
- **Notifications** stay off, so no permission question can open.

## Steps every suite app has

| Suite check | Step | Here |
|---|---|---|
| U1 language | `language` | Settings switches to Hindi and back; in every settings section, the palette, the folder tree, a question and the window: no raw key, no text of the other language, no clipped Hindi |
| U2 theme | `theme` | A light and a dark scheme picked in Settings: window, Settings and terminal follow, texts stay readable (contrast 3 or more), then back to the system's |
| U3 window size | `window-size` | Smallest, large, smallest: panes tile the window, nothing sticks out, the shell sees the new size |
| U4 upgrade | `upgrade` | Starts on the settings and session that 0.5.0 wrote (`shared/src-tauri/src/selftest/v0.5.0/`, made by 0.5.0's own code): every value, tab, split and folder is back, and still there after the file is written again |

`startup-confirmed` shows that the real window makes the call a fresh update waits for (`FG-026`). On Windows the delete flow runs in each PowerShell, `erased-text-…` covers `FG-023`, raw paths in the confirmation fail a step (`FG-022`), and `command-prompt` covers `FG-024` and that an update asks only while a command runs in it (`FG-028`).

A shell with the integration is ready when it marks its prompt. Command Prompt has none, so there it is ready when its prompt is the last thing on the screen and the app's own rule for closing and updating (`pty_busy`) says that nothing runs (`FG-030`).

A failed step's reason ends with the text of the first pane; a shell that does not get ready is named with the state of every pane that was waited for. No picture is taken yet: that needs a new direct dependency per system.
