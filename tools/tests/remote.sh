#!/usr/bin/env bash
# Tests for phone remotes: the Firebase security rules and a two-browser run of the host and phone pages,
# all against Firebase's local emulator (nothing reaches a real Firebase project).
# Needs Node and Java. Installs firebase-tools 13 (works with Java 21) and the SDK in /tmp/mtgsme-fbtest the first time.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
W=/tmp/mtgsme-fbtest
export NODE_PATH="$(npm root -g)"
mkdir -p "$W"
if [ ! -d "$W/node_modules/firebase" ]; then
  (cd "$W" && npm init -y >/dev/null && npm i --silent firebase@13.5.1 firebase-tools@13 >/dev/null)
fi
cp "$ROOT/firebase/database.rules.json" "$W/rules.json"
cp "$ROOT/tools/tests/remote_rules.mjs" "$W/"
[ -f "$ROOT/tools/tests/remote_e2e.js" ] && cp "$ROOT/tools/tests/remote_e2e.js" "$W/"
cat > "$W/firebase.json" <<'J'
{"database":{"rules":"rules.json"},"emulators":{"database":{"port":9000,"host":"127.0.0.1"},"auth":{"port":9099,"host":"127.0.0.1"},"ui":{"enabled":false},"singleProjectMode":true}}
J
# Playwright's own browser, or else a Chromium build from npm (for machines that can't download Playwright's)
if ! node -e "require('fs').accessSync(require('playwright').chromium.executablePath())" 2>/dev/null; then
  [ -d "$W/node_modules/@sparticuz/chromium" ] || (cd "$W" && npm i --silent @sparticuz/chromium >/dev/null)
  export CHROMIUM_PATH="$(cd "$W" && node --input-type=module -e "import c from '@sparticuz/chromium'; console.log(await c.executablePath())")"
fi
CMD="node remote_rules.mjs"
[ -f "$W/remote_e2e.js" ] && CMD="$CMD && node remote_e2e.js $ROOT"
cd "$W" && npx firebase emulators:exec --project demo-mtg --only database,auth "$CMD" 2>&1 | grep -vE "^(i |⚠ )|^\s*$|FIREBASE WARNING|MetadataLookupWarning|trace-warnings"
