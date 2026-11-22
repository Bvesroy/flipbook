#!/usr/bin/env bash
# Install a Dock launcher that always opens the current working tree.
#
# /Applications/FlipBook.app is a frozen build: it carries the code that existed
# when it was packed, not what is in the checkout now. This script writes a tiny
# wrapper app whose only job is to ask tools/app-current.js whether that build
# still matches the checkout, run tools/install-app.sh (--ensure) when it does
# not, and then open the app. Dock it once; after that every edit any agent
# makes is in the app the next time the icon is clicked.
#
#   npm run install:launcher
#
# Env overrides: FLIPBOOK_LAUNCHER_PATH (default /Applications/FlipBook Launcher.app),
# FLIPBOOK_APP_PATH (the app it opens), FLIPBOOK_DOCK_LABEL.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${FLIPBOOK_LAUNCHER_PATH:-/Applications/FlipBook Launcher.app}"
APP="${FLIPBOOK_APP_PATH:-/Applications/FlipBook.app}"
LABEL="${FLIPBOOK_DOCK_LABEL:-FlipBook}"
ICON="$ROOT/build/icon.icns"

[ -f "$ICON" ] || { echo "missing icon: $ICON" >&2; exit 1; }

step() { printf '\n== %s\n' "$1"; }

step "writing $TARGET"
rm -rf "$TARGET"
mkdir -p "$TARGET/Contents/MacOS" "$TARGET/Contents/Resources"

cat > "$TARGET/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>${LABEL}</string>
  <key>CFBundleExecutable</key>
  <string>flipbook-launch</string>
  <key>CFBundleIconFile</key>
  <string>icon.icns</string>
  <key>CFBundleIdentifier</key>
  <string>com.flipbook.launcher</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${LABEL}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleVersion</key>
  <string>1.0</string>
  <key>LSMinimumSystemVersion</key>
  <string>10.15</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
PLIST

cat > "$TARGET/Contents/MacOS/flipbook-launch" <<LAUNCHER
#!/bin/bash
# FlipBook launcher: start the build that matches the working tree.
set -u
ROOT="${ROOT}"
APP="${APP}"
LOG="\$HOME/Library/Logs/FlipBookLauncher.log"
LOCK="/tmp/flipbook-launcher.lock"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
mkdir -p "\$(dirname "\$LOG")"

# A SIGKILL can leave the lock behind. Fifteen minutes is longer than any pack.
if [ -d "\$LOCK" ] && [ -n "\$(find "\$LOCK" -maxdepth 0 -mmin +15 2>/dev/null)" ]; then
  rmdir "\$LOCK" 2>/dev/null || true
fi

if ! mkdir "\$LOCK" 2>/dev/null; then
  # Another click is already checking or rebuilding: show what exists.
  open -a "\$APP" 2>/dev/null
  exit 0
fi
trap 'rmdir "\$LOCK" 2>/dev/null' EXIT

{
  echo "== \$(date '+%Y-%m-%d %H:%M:%S') launch from \$ROOT"
  npm --prefix "\$ROOT" run install:app -- --ensure
} >>"\$LOG" 2>&1
status=\$?

if [ "\$status" -ne 0 ]; then
  # Never block the launch on a modal dialog: a transient build failure must
  # still put the installed build on screen. The log carries the detail.
  osascript -e 'display notification "Could not bring FlipBook up to date; opening the installed build. Log: ~/Library/Logs/FlipBookLauncher.log" with title "FlipBook"' >/dev/null 2>&1 || true
  open -a "\$APP" 2>/dev/null
fi
exit "\$status"
LAUNCHER

chmod +x "$TARGET/Contents/MacOS/flipbook-launch"
cp "$ICON" "$TARGET/Contents/Resources/icon.icns"

step "ad-hoc signing"
codesign --force --deep --sign - "$TARGET"
codesign --verify --deep --strict "$TARGET"

step "docking $LABEL"
# The Dock stores a file tile per app. Skip the write when this launcher is
# already there so re-running the installer cannot pile up duplicates.
URL="file://${TARGET// /%20}/"
if defaults read com.apple.dock persistent-apps 2>/dev/null | grep -qF "$URL"; then
  echo "already in the Dock"
else
  defaults write com.apple.dock persistent-apps -array-add \
    "<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>${URL}</string><key>_CFURLStringType</key><integer>15</integer></dict><key>file-label</key><string>${LABEL}</string></dict><key>tile-type</key><string>file-tile</string></dict>"
  killall Dock
  echo "added to the Dock"
fi

echo
echo "launcher: $TARGET"
echo "opens:    $APP (rebuilt first only when its packed files differ from $ROOT)"
