#!/usr/bin/env bash
# Build FlipBook from this working tree and put it in /Applications.
#
# The packaged bundle is a frozen copy of the source: it contains only the code
# that existed when it was built. This script is the one command that closes that
# gap — pack, ad-hoc sign, quit the running app, replace the bundle, verify the
# bundle really carries the current modules, relaunch.
#
#   npm run install:app            # full: pack, sign, replace, relaunch
#   npm run install:app -- --fast  # reuse dist/mac-arm64/FlipBook.app (already packed)
#   npm run install:app -- --dry   # pack and verify, but do not touch /Applications
#
# Signing: the only codesigning identity on this machine ("Iume Local Signer") is
# invalid for the codesigning policy, so electron-builder's sign step fails with
# "no identity found" and aborts mid-build. Signing discovery is therefore turned
# off and the finished bundle is ad-hoc signed (`--sign -`), which is what a local
# build needs — not something that can be notarised or shipped.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${FLIPBOOK_APP_PATH:-/Applications/FlipBook.app}"
BUILT="$ROOT/dist/mac-arm64/FlipBook.app"
ASAR="$BUILT/Contents/Resources/app.asar"
NODE_ELECTRON="$ROOT/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"

FAST=0
DRY=0
for arg in "$@"; do
  case "$arg" in
    --fast) FAST=1 ;;
    --dry) DRY=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

step() { printf '\n== %s\n' "$1"; }

step "packing from $ROOT"
if [ "$FAST" -eq 1 ] && [ -d "$BUILT" ]; then
  echo "reusing $BUILT"
else
  ( cd "$ROOT" && CSC_IDENTITY_AUTO_DISCOVERY=false ./node_modules/.bin/electron-builder --dir )
fi
[ -d "$BUILT" ] || { echo "pack failed: $BUILT was not produced" >&2; exit 1; }

step "ad-hoc signing"
codesign --force --deep --sign - "$BUILT"
codesign --verify --deep --strict "$BUILT"

step "verifying the bundle carries this tree's code"
# Content, not timestamps: every packed file under main/, renderer/ and
# preload.js is compared byte for byte with the working tree, so a stale or
# half-written bundle cannot be installed by accident.
ELECTRON_RUN_AS_NODE=1 "$NODE_ELECTRON" -e "
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const asar = require('$ROOT/node_modules/@electron/asar');
const archive = '$ASAR';
const listing = asar.listPackage(archive);
const hash = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const wanted = listing.filter((p) => p.startsWith('/main/') || p.startsWith('/renderer/') || p === '/preload.js' || p === '/main.js');
const stale = [];
for (const entry of wanted) {
  const onDisk = path.join('$ROOT', entry);          // listing paths start with '/'
  const inArchive = entry.replace(/^\//, '');        // extractFile wants them without
  if (!fs.existsSync(onDisk)) { stale.push(entry + ' (missing from disk)'); continue; }
  if (!fs.statSync(onDisk).isFile()) continue;       // the listing includes directories
  if (hash(asar.extractFile(archive, inArchive)) !== hash(fs.readFileSync(onDisk))) stale.push(entry);
}
if (stale.length) {
  console.error('the bundle differs from the working tree in ' + stale.length + ' file(s):');
  for (const entry of stale.slice(0, 10)) console.error('  ' + entry);
  process.exit(1);
}
console.log('all ' + wanted.length + ' packed files match the working tree');
"

step "smoke test: the packed app really starts"
# Bytes matching the tree is not the same as an app that opens. The bundle is
# launched against a throwaway profile and must expose a rendered "Flipbook"
# page, which is what a missing or half-written module breaks.
SMOKE_PORT="${FLIPBOOK_SMOKE_PORT:-9339}"
SMOKE_DIR="$(mktemp -d)"
FLIPBOOK_USER_DATA="$SMOKE_DIR" "$BUILT/Contents/MacOS/FlipBook" \
  --remote-debugging-port="$SMOKE_PORT" > "$SMOKE_DIR/launch.log" 2>&1 &
SMOKE_PID=$!
SMOKE_OK=0
for _ in $(seq 1 40); do
  sleep 1
  if curl -s -m 2 "http://127.0.0.1:$SMOKE_PORT/json/list" | grep -q '"title": *"Flipbook"'; then
    SMOKE_OK=1
    break
  fi
  kill -0 "$SMOKE_PID" 2>/dev/null || break
done
if [ "$SMOKE_OK" -ne 1 ]; then
  echo "the packed app did not open a window:" >&2
  grep -vi "GNotificationCenterDelegate" "$SMOKE_DIR/launch.log" | head -20 >&2
  pkill -f "$BUILT/Contents/MacOS/FlipBook" >/dev/null 2>&1 || true
  rm -rf "$SMOKE_DIR"
  exit 1
fi
pkill -f "$BUILT/Contents/MacOS/FlipBook" >/dev/null 2>&1 || true
sleep 1
rm -rf "$SMOKE_DIR"
echo "the bundle opened a Flipbook window against a throwaway profile"

if [ "$DRY" -eq 1 ]; then
  echo "dry run: $BUILT is current; /Applications untouched"
  exit 0
fi

step "quitting the running app"
osascript -e 'tell application "FlipBook" to quit' >/dev/null 2>&1 || true
# The development instance is a different bundle (Electron.app) and holds the
# same library database, so it goes too.
pkill -f "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron $ROOT" >/dev/null 2>&1 || true
sleep 2

step "installing into $TARGET"
mkdir -p "$(dirname "$TARGET")"
if [ -d "$TARGET" ]; then
  rm -rf "$TARGET.old"
  mv "$TARGET" "$TARGET.old"
fi
cp -R "$BUILT" "$TARGET"
xattr -dr com.apple.quarantine "$TARGET" >/dev/null 2>&1 || true
rm -rf "$TARGET.old"

step "launching"
open -a "$TARGET"
echo
echo "installed: $TARGET"
codesign -dv "$TARGET" 2>&1 | grep -E "Identifier|Signature" || true
stat -f "app.asar built %Sm" "$TARGET/Contents/Resources/app.asar"
