#!/bin/sh
# Installs the Windows installer silently (per user, no admin), checks the files, runs the
# self-test of the installed copy when asked (a DEV build only: a production app has none), then
# uninstalls and checks it is gone.
# Runs in Git Bash on the windows-2025 runner. MSYS2_ARG_CONV_EXCL stops Git Bash turning
# the NSIS switch /S into a path.
#
#   desktop/windows/test-installer.sh <setup.exe> [product name] [registry key] [self-test]
#   (the DEV variant: "Agni Forge DEV" KSForgeDev self-test)
set -eu
SETUP=${1:?installer}
NAME=${2:-Agni Forge}
KEY=${3:-KSForge}
SELFTEST=${4:-}
DIR="$LOCALAPPDATA/$NAME"
EXE="$DIR/ks-forge.exe"

echo "installing $SETUP"
MSYS2_ARG_CONV_EXCL="*" "$SETUP" /S
for i in $(seq 1 60); do [ -f "$EXE" ] && break; sleep 1; done
[ -f "$EXE" ] || { echo "::error::not installed: $EXE"; ls -la "$DIR" 2>/dev/null || true; exit 1; }
[ -f "$DIR/uninstall.exe" ] || { echo "::error::no uninstaller"; exit 1; }
echo "installed: $EXE"
# File Explorer's "Open in Agni Forge" (desktop/windows/hooks.nsh).
MSYS2_ARG_CONV_EXCL="*" reg query "HKCU\Software\Classes\Directory\shell\\$KEY\command" /ve | grep -q -- '-d' || { echo "::error::Open in $NAME is not registered"; exit 1; }
echo "explorer menu: registered"

if [ -n "$SELFTEST" ]; then
  echo "self-test of the installed copy"
  HERE=$(cd "$(dirname "$0")/../.." && pwd)
  node "$HERE/shared/node_modules/ks-utility/typescript/tools/run-selftest.mjs" "$EXE" --app ks-forge \
    --required "$HERE/desktop/windows/selftest-required.json" --timeout 420 || { echo "::error::self-test failed"; exit 1; }
fi

echo "uninstalling"
MSYS2_ARG_CONV_EXCL="*" "$DIR/uninstall.exe" /S
for i in $(seq 1 60); do [ ! -f "$EXE" ] && break; sleep 1; done
[ ! -f "$EXE" ] || { echo "::error::still installed after uninstall"; exit 1; }
if MSYS2_ARG_CONV_EXCL="*" reg query "HKCU\Software\Classes\Directory\shell\\$KEY" > /dev/null 2>&1; then echo "::error::Open in $NAME left behind"; exit 1; fi
echo "uninstalled"
