# Agni Forge (`ks-forge`)

Fast, private terminal (`com.ks.forge`, Class C) for macOS (Apple silicon) and Windows (x64) built with Rust + Tauri 2 + TypeScript/React + xterm.js (WebGL) + `portable-pty`.
Read `specs/index.md` first, then open only the spec page you need.

## Where Things Are

- `shared/src/` — React 19 UI, own CSS (`--bg`, `--fg`, `--accent`), `locales/{en,hi}.json`, `lib/i18n.ts`.
- `shared/src-tauri/` — Rust backend (`integration.rs`, `src/lib.rs`, `Cargo.toml` placeholder `0.0.0`).
- `desktop/mac/` & `desktop/windows/` — OS overrides, dmg script, installer test, and `src/platform.rs` compiled via `#[path]`.
- `mobile/android/`, `mobile/ios/`, `tv/google-tv/` — `.gitkeep` placeholders.
- `scripts/` (`tauri.mjs`, `set-version.mjs`, `test/`), `specs/` (OKF v0.2, `progress.md`, `issues.md` `FG`, `log.md`), `docs/THIRD_PARTY.md`.

## Commands

Wrap heavy Rust builds with `../scripts/quiet-build.sh` (16 GB RAM build lock):

- Dev: `(cd shared && npm run tauri dev)`
- UI build & tests: `(cd shared && npm run build && npm test && npm run test:lang)`
- Release scripts test: `node --test scripts/test/`
- Rust tests & clippy: `(cd shared/src-tauri && cargo test -q && cargo clippy --all-targets -- -D warnings)`
- Release bundle: `(cd shared && npm run tauri build -- --bundles app)` (nsis on Windows)
- DEV self-test bundle: `(cd shared && npm run tauri build -- --bundles app --config src-tauri/tauri.dev.conf.json --features ks-selftest)`
- Run self-test: `node shared/node_modules/ks-utility/typescript/tools/run-selftest.mjs "shared/src-tauri/target/release/bundle/macos/Agni Forge DEV.app/Contents/MacOS/ks-forge" --app ks-forge --required selftest-required.json`
- Suite check: `node shared/node_modules/ks-utility/typescript/tools/suite-check.mjs .`

## Rules Broken Most Often

Full constraints live in [`specs/constraints.md`](specs/constraints.md).

1. **Author & zero AI attribution (D60):** Commit with the git name that is already set, with no Co-authored-by or AI attribution lines.
2. **Never edit the user's shell startup files:** Shell integration stays non-invasive (`shared/src-tauri/src/integration.rs`). Nothing about terminal content ever leaves the computer.
3. **EN/HI parity & message codes:** All UI strings live in `shared/src/locales/{en,hi}.json` or `common.*`; Rust sends `msg!` codes, never sentences. Use approved Hindi terms (`हिस्सा` for Pane, `बांटें` for Split).
4. **Original design & minimal dependencies:** Never copy code/icons/themes from other terminals. Record every dependency licence in `docs/THIRD_PARTY.md`.
5. **Pinned `ks-utility` tag & DEV-only self-test:** Keep `shared/package.json` and `shared/src-tauri/Cargo.toml` on the same `ks-utility` tag (auto-bumped by `ks-utility-bump.yml`). Keep `ks-selftest` strictly out of production builds (`specs/self-test.md`).
6. **Testing & round limit (D80):** Every bug gets a test that stays, automatic or on a real device, see section 5 of the main KS-Suite `AGENTS.md` (D80). The full suite, both together, ends within 30 minutes; one device round within 20.

Never read generated files: `node_modules/`, `dist/`, `shared/src-tauri/target/`, `shared/src-tauri/gen/`, `package-lock.json`, `Cargo.lock`.
