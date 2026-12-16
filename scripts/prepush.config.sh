# This app's settings for scripts/prepush.sh (the template is ks-utility's scripts/prepush.sh):
# what ci.yml runs, for what a round touches. Commands run from the repository root. The Tauri
# project is in shared/.
KOTLIN_PATHS='^$'
KOTLIN_CMDS=()
TS_PATHS='^$'
TS_CMDS=()
TAURI_PATHS='^shared/|^\.github/|^specs/|^scripts/|^CHANGELOG\.md$|^ks-suite\.json$'
TAURI_CMDS=(
  "node shared/node_modules/ks-utility/typescript/tools/suite-check.mjs . --rehearsal"
  "npm --prefix shared run test:lang"
  "npm --prefix shared test"
  "node --test scripts/test/"
  "export PATH=\"\$HOME/.cargo/bin:\$PATH\"; cargo test --manifest-path shared/src-tauri/Cargo.toml"
)
