#!/bin/bash
set -euo pipefail
app="$RUNNER_TEMP/FreeTune.xcarchive/Products/Applications/freetune.app"
test -d "$app"
if [ "${FREETUNE_PREPARE_NATIVE_BASE:-false}" = 'true' ] || [ "${DEVICE_DEBUG:-false}" = 'true' ]; then
  test ! -e "$app/main.jsbundle"
else
  test -s "$app/main.jsbundle"
fi
test -s "$app/PrivacyInfo.xcprivacy"
test -s "$RUNNER_TEMP/FreeTune.xcarchive/dSYMs/freetune.app.dSYM/Contents/Resources/DWARF/freetune"
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleSupportedPlatforms:0' "$app/Info.plist")" = iPhoneOS
expected_bundle=com.freetune
if [ "${DEVICE_DEBUG:-false}" = 'true' ]; then expected_bundle=com.freetune.dev; fi
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")" = "$expected_bundle"
if [ "${DEVICE_DEBUG:-false}" = 'true' ]; then
  python3 - "$app/Info.plist" <<'PY'
import os, plistlib, sys
from pathlib import Path
path = Path(sys.argv[1])
info = plistlib.loads(path.read_bytes())
info['CFBundleDisplayName'] = 'FreeTune Dev'
info['FreeTuneMetroHost'] = os.environ['METRO_HOST']
info['NSLocalNetworkUsageDescription'] = 'Connect to your computer to preview FreeTune changes during development.'
info['NSAppTransportSecurity']['NSAllowsArbitraryLoads'] = True
path.write_bytes(plistlib.dumps(info))
PY
fi
xcrun lipo "$app/freetune" -verify_arch arm64
xcrun vtool -show-build "$app/freetune" | tee "$RUNNER_TEMP/ios-device-platform.txt"
grep -Eq 'platform IOS$' "$RUNNER_TEMP/ios-device-platform.txt"
{
  echo "source=$(git rev-parse HEAD)"
  echo 'signing=unsigned; distribution export and validation required'
  xcodebuild -version
  xcrun --sdk iphoneos --show-sdk-version
  /usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Info.plist"
  /usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$app/Info.plist"
  xcrun dwarfdump --uuid "$app/freetune"
  xcrun dwarfdump --uuid "$RUNNER_TEMP/FreeTune.xcarchive/dSYMs/freetune.app.dSYM"
} > "$RUNNER_TEMP/ios-release-manifest.txt"
if [ "${FREETUNE_PREPARE_NATIVE_BASE:-false}" = 'true' ]; then
  ditto -c -k --keepParent "$RUNNER_TEMP/FreeTune.xcarchive" "$RUNNER_TEMP/FreeTune-native-base.zip"
  python3 scripts/ios-native-base.py record "$RUNNER_TEMP/FreeTune-native-base.zip" "$RUNNER_TEMP/ios-native-base.json"
  exit 0
fi
(
  ditto -c -k --keepParent "$RUNNER_TEMP/FreeTune.xcarchive" "$RUNNER_TEMP/FreeTune-unsigned-archive.zip"
  unzip -t "$RUNNER_TEMP/FreeTune-unsigned-archive.zip" | tail -n 1
  shasum -a 256 "$RUNNER_TEMP/FreeTune-unsigned-archive.zip"
) &
archive_pid=$!
(
  mkdir -p "$RUNNER_TEMP/iphone-package/Payload"
  ditto "$app" "$RUNNER_TEMP/iphone-package/Payload/freetune.app"
  cd "$RUNNER_TEMP/iphone-package"
  ditto -c -k --keepParent Payload "$RUNNER_TEMP/FreeTune-unsigned-device.ipa"
  unzip -t "$RUNNER_TEMP/FreeTune-unsigned-device.ipa" | tail -n 1
  shasum -a 256 "$RUNNER_TEMP/FreeTune-unsigned-device.ipa"
) &
ipa_pid=$!
archive_status=0
ipa_status=0
wait "$archive_pid" || archive_status=$?
wait "$ipa_pid" || ipa_status=$?
if [ "$archive_status" -ne 0 ] || [ "$ipa_status" -ne 0 ]; then
  echo "::error::iPhone packaging failed (archive: $archive_status, IPA: $ipa_status)."
  exit 1
fi
