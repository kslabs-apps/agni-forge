#!/bin/sh
# D52: makes the suite's free self-signed code-signing certificate for the Mac apps (no Apple
# Developer account). Run once, by the owner or the orchestrator, on a trusted Mac.
#
#   scripts/mac/make-signing-cert.sh [--dry-run] [--out-dir DIR] [--backup-dir DIR] [--days N]
#                                    [--passphrase-file FILE]
#
# What it does (nothing is put in any keychain; no GitHub secret is touched):
#   1. makes a key and a self-signed certificate (CN "KS Suite Mac Signing", code-signing use only,
#      valid --days, default 9125 = 25 years) in a private temporary folder;
#   2. exports an encrypted .p12 (random password) to DIR (default ~/.ks-suite-signing), never
#      inside a git repository, with the password in a 0600 file beside it and the base64 text of the
#      .p12 for the GitHub secret;
#   3. puts an encrypted backup (a .p12 and the password, the password encrypted with a passphrase
#      you type, or read from --passphrase-file) in the backup folder (default ~/KS-Suite-backups);
#   4. prints the certificate's SHA-1, dates and the commands that load the secrets from the files.
# It prints no secret, and refuses to overwrite anything or to write inside a git repository.
# --dry-run checks the tools and the paths and shows what it would do, and creates nothing.
set -eu
umask 077

DRY=0
OUT="$HOME/.ks-suite-signing"
BACKUP="$HOME/KS-Suite-backups"
DAYS=9125
PASSFILE=""
NAME="ks-suite-mac-signing"
CN="KS Suite Mac Signing"
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --out-dir) OUT=${2:?--out-dir needs a folder}; shift ;;
    --backup-dir) BACKUP=${2:?--backup-dir needs a folder}; shift ;;
    --days) DAYS=${2:?--days needs a number}; shift ;;
    --passphrase-file) PASSFILE=${2:?--passphrase-file needs a file}; shift ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
case "$DAYS" in ''|*[!0-9]*) echo "--days must be a number" >&2; exit 2 ;; esac

STAMP=$(date +%Y%m%d)
P12="$OUT/$NAME.p12"
PWFILE="$OUT/$NAME.password"
B64="$OUT/$NAME.p12.base64"
BK="$BACKUP/mac-signing-$STAMP"
say() { printf '%s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# Prefer macOS's own openssl: its .p12 files import into every macOS (OpenSSL 3 needs -legacy).
OPENSSL=/usr/bin/openssl
[ -x "$OPENSSL" ] || OPENSSL=$(command -v openssl || true)
[ -n "$OPENSSL" ] || die "openssl not found"
LEGACY=""
if "$OPENSSL" version | grep -q '^OpenSSL 3'; then LEGACY="-legacy"; fi
command -v base64 >/dev/null || die "base64 not found"

# Never inside a git repository (a certificate must not be committed).
in_repo() {
  d=$1
  while [ ! -d "$d" ] && [ "$d" != "/" ]; do d=$(dirname "$d"); done
  git -C "$d" rev-parse --git-dir >/dev/null 2>&1
}
for d in "$OUT" "$BACKUP"; do
  if in_repo "$d"; then die "$d is inside a git repository; choose a folder outside every repository"; fi
done
for f in "$P12" "$PWFILE" "$B64" "$BK"; do
  if [ -e "$f" ]; then die "$f already exists; this script never overwrites (move it away on purpose first)"; fi
done
if [ -n "$PASSFILE" ] && [ ! -s "$PASSFILE" ]; then die "--passphrase-file $PASSFILE is missing or empty"; fi

say "Plan (D52, KS Suite Mac signing certificate):"
say "  certificate    CN=$CN, code signing only, $DAYS days, RSA 3072, self-signed"
say "  .p12           $P12  (password in $PWFILE, mode 0600)"
say "  secret text    $B64"
say "  backup         $BK/ (.p12 and the password encrypted with a passphrase)"
say "  openssl        $OPENSSL${LEGACY:+ ($LEGACY)}"
say "  keychain       not used; nothing is added to any keychain"
if [ "$DRY" = 1 ]; then
  say "Dry run: nothing was created."
  exit 0
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT" "$BK"
chmod 700 "$OUT" "$BK"

cat > "$WORK/openssl.cnf" <<CNF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $CN
O = KS Labs
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
subjectKeyIdentifier = hash
CNF

"$OPENSSL" req -x509 -newkey rsa:3072 -nodes -sha256 -days "$DAYS" -config "$WORK/openssl.cnf" \
  -keyout "$WORK/key.pem" -out "$WORK/cert.pem" 2>/dev/null
"$OPENSSL" rand -hex 24 > "$WORK/password"
"$OPENSSL" pkcs12 -export $LEGACY -inkey "$WORK/key.pem" -in "$WORK/cert.pem" -name "$CN" \
  -passout "file:$WORK/password" -out "$WORK/cert.p12" 2>/dev/null

cp "$WORK/cert.p12" "$P12"
cp "$WORK/password" "$PWFILE"
base64 < "$WORK/cert.p12" | tr -d '\n' > "$B64"
chmod 600 "$P12" "$PWFILE" "$B64"

# Backup: the .p12 (already encrypted) and the password encrypted with a passphrase.
cp "$WORK/cert.p12" "$BK/$NAME.p12"
if [ -n "$PASSFILE" ]; then
  "$OPENSSL" enc -aes-256-cbc -pbkdf2 -salt -pass "file:$PASSFILE" -in "$WORK/password" -out "$BK/$NAME.password.enc"
else
  [ -r /dev/tty ] || die "no terminal for the backup passphrase; use --passphrase-file (the files in $OUT are made; the backup is not)"
  say "Type a passphrase for the backup of the password (nothing is shown); you will be asked twice."
  "$OPENSSL" enc -aes-256-cbc -pbkdf2 -salt -in "$WORK/password" -out "$BK/$NAME.password.enc"
fi
chmod 600 "$BK"/*

# Check the backup opens (only when a passphrase file was given; a typed one was checked by openssl).
if [ -n "$PASSFILE" ]; then
  "$OPENSSL" enc -d -aes-256-cbc -pbkdf2 -pass "file:$PASSFILE" -in "$BK/$NAME.password.enc" | cmp -s - "$WORK/password" || die "the backup does not decrypt"
fi

SHA1=$("$OPENSSL" x509 -in "$WORK/cert.pem" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g')
say "Done."
say "  SHA-1 (the app's designated requirement names it): $SHA1"
say "  $("$OPENSSL" x509 -in "$WORK/cert.pem" -noout -dates | tr '\n' ' ')"
say "Next, run by the owner (the values are read from the files, never shown):"
say "  gh secret set KS_MAC_CERT_P12_BASE64 -R kslabs-apps/agni-forge < \"$B64\""
say "  gh secret set KS_MAC_CERT_PASSWORD -R kslabs-apps/agni-forge < \"$PWFILE\""
say "Then keep $BK safe, and delete $B64 once the secret is set."
