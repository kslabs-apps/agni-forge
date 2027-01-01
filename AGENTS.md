# ks-forge (Agni Forge)

Fast, private terminal for macOS (Apple silicon) and Windows (x64, Win10 1809+): tabs, split panes, profiles, themes, command palette, settings UI/file. Bundle ID: `com.ks.forge`.

## Stack & Layout
- **Rust + Tauri 2 + TypeScript/React** (approved exception to Kotlin rule; `specs/plan.md`).
- Toolchain: Rust 1.100 (`rust-toolchain.toml`), Node 26 / npm 11, Tauri 2.12, React 19.3, TS 6.0, Vite 8.3, xterm.js 6.0 (WebGL), `portable-pty`, own CSS + Lucide icons.
- One Tauri app in `shared/` (`shared/src/` UI, `shared/src-tauri/` Rust). `desktop/{mac,windows}/` hold Tauri overrides (`scripts/tauri.mjs`), packaging/installer tests, and `platform.rs` (included via `#[path]` in `shared/src-tauri/src/lib.rs`). Other platform folders: `.gitkeep` only.
- Version placeholder: `0.0.0` in `shared/src-tauri/Cargo.toml`; release builds set tag version via `scripts/set-version.mjs`.

## Invariants (do not break)
- **Privacy/network:** no ads, analytics, or crash reporting; network only for app updates (manual or opt-in every 3 days, off by default); terminal content never leaves the device.
- **Shell integration** never edits user startup files (`shared/src-tauri/src/integration.rs`).
- **UI & i18n:** EN/HI in `shared/src/locales/{en,hi}.json` or `ks-utility` `common.*` via `t()` (`shared/src/lib/i18n.ts`); Rust sends `msg!` codes, never sentences. Hindi terms: Pane = हिस्सा, Split = बांटें. Colours from active theme (`--bg`, `--fg`, `--accent` in `shared/src/styles.css`). Original design only (never copy other terminals).
- **Speed claims** only from `docs/benchmarks.md`. Check `specs/dependencies.md` before adding deps; list licences in `docs/THIRD_PARTY.md`.
- **`ks-core` (`ks-utility`):** pinned to one matching version tag (`v0.42.1` in `v0.9.0`, features `signed-update`, `curl-transport`, DEV-only `ks-selftest`) in `shared/package.json` and `shared/src-tauri/Cargo.toml`; auto-bumped by `ks-utility-bump.yml`; release runs `ks-suite-check`. macOS DMG uses LZMA (`ULMO`).
- **Specs:** OKF v0.2 in `specs/` only (`specs/index.md`, `specs/log.md` `# YYYY-MM-DD`).

## Commands (wrap cargo with `../scripts/quiet-build.sh`)
```bash
# CLI cheat sheet (run in shared/ unless noted)
npm install                               # install JS deps
npm run tauri dev                         # dev window
npm run build && npm test && npm run test:lang
node --test ../scripts/test/              # root script tests
cd src-tauri && cargo test && cargo clippy --all-targets -- -D warnings
npm run tauri build -- --bundles app      # macOS (nsis on Windows)
npm run tauri build -- --bundles app --config src-tauri/tauri.dev.conf.json --features ks-selftest
node node_modules/ks-utility/typescript/tools/run-selftest.mjs "src-tauri/target/release/bundle/macos/Agni Forge DEV.app/Contents/MacOS/ks-forge" --app ks-forge --required ../selftest-required.json
```
Use `graphify query` when `graphify-out/graph.json` exists; never read `node_modules/`, `dist/`, `target/`, `gen/`, `package-lock.json`, `Cargo.lock`, `graphify-out/graph.json`.
