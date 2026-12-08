#!/usr/bin/env bash
# Builds the macOS app icon from the Icon Composer source (a copy of the iOS
# app's AppIcon.icon), so the desktop app shows the same icon as the App Store
# one. Needs Xcode 26 or later (actool). Writes:
#   src-tauri/icons/macos/Assets.car  the icon macOS 26+ shows (CFBundleIconName)
#   src-tauri/icons/icon.icns         the same icon for earlier macOS (CFBundleIconFile)
set -euo pipefail
cd "$(dirname "$0")/../src-tauri/icons"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
xcrun actool "$PWD/macos/AppIcon.icon" --compile "$out" --platform macosx \
  --minimum-deployment-target 10.15 --app-icon AppIcon \
  --output-partial-info-plist "$out/partial.plist" >/dev/null
cp "$out/Assets.car" macos/Assets.car
cp "$out/AppIcon.icns" icon.icns
echo "Updated macos/Assets.car and icon.icns"
