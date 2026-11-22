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
#   npm run install:app -- --ensure # only build when the installed app is stale, then open it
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
NODE_ELECTRON="$ROOT/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"

FAST=0
DRY=0
ENSURE=0
for arg in "$@"; do
  case "$arg" in
    --fast) FAST=1 ;;
    --dry) DRY=1 ;;
    --ensure) ENSURE=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

step() { printf '\n== %s\n' "$1"; }

# --ensure is the launcher's path: open the installed app when it already
# carries this checkout, otherwise run the full build below first. It is
# deliberately exclusive with the two build-shortcut flags.
if [ "$ENSURE" -eq 1 ] && { [ "$FAST" -eq 1 ] || [ "$DRY" -eq 1 ]; }; then
  echo "--ensure cannot be combined with --fast or --dry" >&2
  exit 2
fi

if [ "$ENSURE" -eq 1 ]; then
  if ELECTRON_RUN_AS_NODE=1 "$NODE_ELECTRON" "$ROOT/tools/app-current.js" "$TARGET" >/dev/null 2>&1; then
    echo "$TARGET already carries this checkout; opening it"
    open -a "$TARGET"
    exit 0
  fi
  # The build takes a while with no window to show it, so say so up front.
  osascript -e 'display notification "Rebuilding the app from the working tree…" with title "FlipBook"' >/dev/null 2>&1 || true
fi

# One builder at a time. Several agents can ask for a build (the Dock launcher,
# a test run, a manual install), and two electron-builder runs writing the same
# dist directory interleave file data into a corrupt app.asar. Serialise them;
# a lock older than twenty minutes is from a killed run and is reclaimed.
INSTALL_LOCK="${TMPDIR:-/tmp}/flipbook-install.lock"
acquire_install_lock() {
  local waited=0
  while ! mkdir "$INSTALL_LOCK" 2>/dev/null; do
    if [ -d "$INSTALL_LOCK" ] && [ -n "$(find "$INSTALL_LOCK" -maxdepth 0 -mmin +20 2>/dev/null)" ]; then
      rmdir "$INSTALL_LOCK" 2>/dev/null || true
      continue
    fi
    if [ "$waited" -ge 600 ]; then
      echo "another FlipBook build is still running (lock: $INSTALL_LOCK)" >&2
      exit 1
    fi
    sleep 2
    waited=$((waited + 2))
  done
  trap 'rmdir "$INSTALL_LOCK" 2>/dev/null' EXIT
}
acquire_install_lock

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
# Content, not timestamps: every packed file is compared byte for byte with the
# working tree, so a stale or half-written bundle cannot be installed by
# accident. The same check answers the launcher's "is the app current?" question.
ELECTRON_RUN_AS_NODE=1 "$NODE_ELECTRON" "$ROOT/tools/app-current.js" "$BUILT"

step "smoke test: the packed app really starts"
# Bytes matching the tree is not the same as an app that opens. The bundle is
# launched against a throwaway profile and must expose a rendered "Flipbook"
# page, which is what a missing or half-written module breaks.
SMOKE_PORT="${FLIPBOOK_SMOKE_PORT:-$((9300 + RANDOM % 500))}"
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
