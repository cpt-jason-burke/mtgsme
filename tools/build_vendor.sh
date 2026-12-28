#!/usr/bin/env bash
# Rebuilds the two third-party files the phone remotes load, from npm, pinned to these versions:
#   docs/vendor/firebase.js  Firebase web SDK (app, anonymous sign-in, Realtime Database), one ES module
#   docs/vendor/qrcode.js    qrcode-generator by Kazuhiko Arase (MIT), for the join QR code
# They are kept in the repo so the app doesn't depend on another site being up. Run by hand after changing a version.
set -euo pipefail
FIREBASE=13.5.1
QRCODE=2.0.4
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
W="$(mktemp -d)"
cd "$W"
npm init -y >/dev/null
npm i --silent "firebase@$FIREBASE" "qrcode-generator@$QRCODE" esbuild@0.25 >/dev/null
cat > entry.js <<'J'
export { initializeApp } from "firebase/app";
export { getAuth, signInAnonymously, connectAuthEmulator } from "firebase/auth";
export { getDatabase, ref, get, set, remove, push, onValue, onChildAdded, serverTimestamp, connectDatabaseEmulator } from "firebase/database";
J
mkdir -p "$ROOT/docs/vendor"
npx esbuild entry.js --bundle --format=esm --minify --target=es2019 --legal-comments=eof \
  --banner:js="/* Firebase JS SDK $FIREBASE (Apache-2.0), bundled by tools/build_vendor.sh */" --outfile="$ROOT/docs/vendor/firebase.js" --log-level=warning
npx esbuild node_modules/qrcode-generator/dist/qrcode.js --minify --target=es2019 --legal-comments=eof \
  --banner:js="/* qrcode-generator $QRCODE, Copyright (c) 2009 Kazuhiko Arase, MIT license, built by tools/build_vendor.sh */" --outfile="$ROOT/docs/vendor/qrcode.js" --log-level=warning
rm -rf "$W"
ls -la "$ROOT/docs/vendor"
