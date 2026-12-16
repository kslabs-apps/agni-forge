#!/bin/sh
# FG-013/FG-016: checks that a built app carries the folder-access purpose strings: every
# *UsageDescription key of desktop/mac/Info.plist is in the app's Info.plist, and the English and
# Hindi InfoPlist.strings are inside Resources and valid.
#
#   scripts/mac/check-bundle.sh "<path>/Agni Forge.app" [desktop/mac/Info.plist]
set -eu
APP=${1:?app bundle}
SRC=${2:-$(dirname "$0")/../../desktop/mac/Info.plist}
fail() { echo "::error title=Folder access strings::$1" >&2; exit 1; }
KEYS=$(plutil -convert xml1 -o - "$SRC" | sed -n 's|.*<key>\(NS[A-Za-z]*UsageDescription\)</key>.*|\1|p')
[ -n "$KEYS" ] || fail "no purpose strings in $SRC"
for k in $KEYS; do
  v=$(/usr/libexec/PlistBuddy -c "Print :$k" "$APP/Contents/Info.plist" 2>/dev/null) || fail "$k is not in the app's Info.plist"
  [ -n "$v" ] || fail "$k is empty in the app's Info.plist"
  for l in en hi; do
    f="$APP/Contents/Resources/$l.lproj/InfoPlist.strings"
    [ -f "$f" ] || fail "$f is missing"
    plutil -lint "$f" >/dev/null || fail "$f is not valid"
    plutil -convert xml1 -o - "$f" | grep -q "<key>$k</key>" || fail "$k is not in $l.lproj/InfoPlist.strings"
  done
done
/usr/libexec/PlistBuddy -c "Print :CFBundleLocalizations" "$APP/Contents/Info.plist" | grep -q 'hi' || fail "CFBundleLocalizations has no hi"
echo "folder-access strings present: $(echo $KEYS | wc -w | tr -d ' ') keys, en and hi"
