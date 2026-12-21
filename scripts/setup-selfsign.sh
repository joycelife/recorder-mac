#!/bin/zsh
# Create a self-signed code-signing identity in a dedicated keychain so that
# macOS TCC grants (screen recording / accessibility) survive app rebuilds.
#
# Why: ad-hoc signatures ("codesign -s -") have a cdhash-based designated
# requirement that changes on every rebuild, so macOS invalidates the grant.
# A certificate-based identity yields:
#   identifier "<bundle-id>" and certificate root = H"<sha1>"
# which stays stable across rebuilds.
#
# Usage: setup-selfsign.sh [output-dir] [common-name] [keychain-password]
# Prints the env vars to use with electron-builder at the end.

set -euo pipefail

DIR="${1:-$HOME/.workbuddy/local-codesign}"
CN="${2:-Local Dev Code Signer}"
PASS="${3:-local-sign}"
KC="$DIR/local-codesign.keychain-db"

mkdir -p "$DIR"
cd "$DIR"

if [[ ! -f key.pem || ! -f cert.pem ]]; then
  echo "== generating self-signed code-signing certificate (CN=$CN)"
  openssl req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes \
    -keyout key.pem -out cert.pem \
    -subj "/CN=$CN/O=$(id -un)" \
    -addext "basicConstraints=critical,CA:FALSE" \
    -addext "keyUsage=critical,digitalSignature" \
    -addext "extendedKeyUsage=critical,codeSigning" \
    -addext "subjectKeyIdentifier=hash"
else
  echo "== reusing existing cert/key in $DIR"
fi

# macOS `security import` cannot read modern PBES2/RC2 p12 defaults; force legacy algos.
openssl pkcs12 -export -legacy \
  -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 \
  -inkey key.pem -in cert.pem -out identity.p12 -passout pass:"$PASS"

if [[ ! -f "$KC" ]]; then
  echo "== creating dedicated keychain"
  security create-keychain -p "$PASS" "$KC"
fi
security set-keychain-settings -lut 21600 "$KC"
security unlock-keychain -p "$PASS" "$KC"

security import identity.p12 -k "$KC" -P "$PASS" \
  -T /usr/bin/codesign -T /usr/bin/security -A >/dev/null
# Allow codesign to use the key without an interactive prompt.
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$PASS" "$KC" >/dev/null

# Without trusting the self-signed cert, find-identity reports CSSMERR_TP_NOT_TRUSTED.
security add-trusted-cert -r trustRoot -k "$KC" "$DIR/cert.pem" 2>/dev/null || true

# codesign only resolves the identity when the keychain is in the user search list.
EXISTING=$(security list-keychains -d user | tr -d '"' | tr '\n' ' ')
if [[ "$EXISTING" != *"$KC"* ]]; then
  security list-keychains -d user -s "$KC" $(security list-keychains -d user | tr -d '"')
fi

echo "== identity:"
security find-identity -v -p codesigning | sed '/^$/d'

SHA1=$(openssl x509 -in cert.pem -noout -fingerprint -sha1 | sed 's/.*=//' | tr -d ':' | tr 'A-Z' 'a-z')
cat <<EOF

Done. Identity ready.

Build with:
  export NODE_OPTIONS=""
  export CSC_NAME="$CN"
  export CSC_KEYCHAIN="$KC"
  security unlock-keychain -p "$PASS" "\$CSC_KEYCHAIN"
  npx electron-builder --mac --arm64

Verify after signing:
  codesign -dv --verbose=2 <app>            # Authority=$CN
  codesign -d -r- <app>                     # designated => identifier ... certificate root = H"$SHA1"

Note: the first build signed with this identity still needs ONE fresh grant
(reset stale ad-hoc entries with: tccutil reset ScreenCapture <bundle-id> and
tccutil reset Accessibility <bundle-id>). Later rebuilds keep the grant.
EOF
