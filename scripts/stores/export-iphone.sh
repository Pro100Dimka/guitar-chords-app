set -euo pipefail
umask 077
if [ "$DEVICE_PREVIEW" = 'true' ]; then
  test "$UPLOAD_TO_APP_STORE" != 'true'
  APPSTORE_APP_PROFILE_BASE64="$PREVIEW_APP_PROFILE_BASE64"
  export APPSTORE_APP_PROFILE_BASE64
fi
for secret in APPSTORE_CERTIFICATE_BASE64 APPSTORE_CERTIFICATE_PASSWORD APPSTORE_APP_PROFILE_BASE64; do
  test -n "${!secret}" || { echo "Missing signing secret: $secret" >&2; exit 1; }
done
signing="$RUNNER_TEMP/freetune-signing"
keychain="$signing/distribution.keychain-db"
mkdir -p "$signing"
cleanup() {
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  if [ -f "$signing/installed-profiles.txt" ]; then
    while IFS= read -r profile; do rm -f "$profile"; done < "$signing/installed-profiles.txt"
  fi
  rm -rf "$signing"
}
trap cleanup EXIT
grep -Fx "source=$SOURCE_COMMIT" "$RUNNER_TEMP/source-archive/ios-release-manifest.txt"
ditto -x -k "$RUNNER_TEMP/source-archive/FreeTune-unsigned-archive.zip" "$RUNNER_TEMP"
archive="$RUNNER_TEMP/FreeTune.xcarchive"
if [ "$DEVICE_PREVIEW" != 'true' ]; then test -s "$archive/Products/Applications/freetune.app/main.jsbundle"; fi
printf '%s' "$APPSTORE_CERTIFICATE_BASE64" | base64 --decode > "$signing/distribution.p12"
keychain_password=$(openssl rand -hex 32)
security create-keychain -p "$keychain_password" "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 1200 "$keychain"
security import "$signing/distribution.p12" -P "$APPSTORE_CERTIFICATE_PASSWORD" -k "$keychain" -T /usr/bin/codesign -T /usr/bin/security >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" "$HOME/Library/Keychains/login.keychain-db"
python3 - <<'PY'
import base64, datetime, os, plistlib, subprocess, uuid
from pathlib import Path
root = Path(os.environ['RUNNER_TEMP'])
signing = root / 'freetune-signing'
team = 'UDM787462L'
preview = os.environ['DEVICE_PREVIEW'] == 'true'
bundle_id = 'com.freetune.dev' if preview else 'com.freetune'
app = root / 'FreeTune.xcarchive/Products/Applications/freetune.app'
app_info = plistlib.loads((app / 'Info.plist').read_bytes())
assert app_info['CFBundleIdentifier'] == bundle_id
if os.environ['STORE_VERSION']:
    for target in (app, app / 'PlugIns/RecognitionControl.appex'):
        info = plistlib.loads((target / 'Info.plist').read_bytes())
        assert info['CFBundleVersion'] == os.environ['STORE_BUILD']
        assert info['CFBundleShortVersionString'] == os.environ['STORE_VERSION']
assert bool(app_info.get('FreeTuneMetroHost')) == preview
# Earlier archives packaged NumPy link inputs. Only modify the
# runner's extracted copy before Xcode signs the distribution.
numpy = app / 'StemPython/lib/python3.13/numpy'
for name in ('random/lib/libnpyrandom.a', '_core/lib/libnpymath.a'):
    library = numpy / name
    if not library.resolve().is_relative_to(app.resolve()):
        raise SystemExit('Unexpected NumPy library path')
    library.unlink(missing_ok=True)
if any(app.rglob('*.a')):
    raise SystemExit('Unexpected static library in application bundle')
profiles = {}
signing_targets = {bundle_id: 'APPSTORE_APP_PROFILE_BASE64'}
control = app / 'PlugIns/RecognitionControl.appex'
if control.is_dir():
    control_info = plistlib.loads((control / 'Info.plist').read_bytes())
    assert control_info['CFBundleIdentifier'] == bundle_id + '.RecognitionControl'
    signing_targets[control_info['CFBundleIdentifier']] = (
        'PREVIEW_EXTENSION_PROFILE_BASE64' if preview else 'APPSTORE_EXTENSION_PROFILE_BASE64'
    )
for bundle, secret in signing_targets.items():
    encoded_profile = os.environ.get(secret)
    if not encoded_profile:
        raise SystemExit(f'Missing signing secret: {secret}')
    data = base64.b64decode(encoded_profile, validate=True)
    source = signing / (bundle + '.mobileprovision')
    source.write_bytes(data)
    profile = plistlib.loads(subprocess.check_output(['security', 'cms', '-D', '-i', str(source)]))
    entitlements = profile['Entitlements']
    assert profile['TeamIdentifier'] == [team]
    assert entitlements['application-identifier'] == team + '.' + bundle
    assert not entitlements.get('get-task-allow')
    assert not profile.get('ProvisionsAllDevices')
    if preview:
        assert '00008120-000265883A98201E' in profile.get('ProvisionedDevices', [])
    else:
        assert not profile.get('ProvisionedDevices')
    assert profile['ExpirationDate'] > datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
    identifier = profile['UUID']
    assert str(uuid.UUID(identifier)) == identifier.lower()
    profiles[bundle] = identifier
    for directory in ['Library/MobileDevice/Provisioning Profiles', 'Library/Developer/Xcode/UserData/Provisioning Profiles']:
        target = Path.home() / directory / (identifier + '.mobileprovision')
        target.parent.mkdir(parents=True, exist_ok=True)
        with (signing / 'installed-profiles.txt').open('a') as installed:
            installed.write(str(target) + '\n')
        target.write_bytes(data)
options = dict(method='release-testing' if preview else 'app-store-connect', destination='export', signingStyle='manual',
               teamID=team, signingCertificate='Apple Distribution', provisioningProfiles=profiles,
               manageAppVersionAndBuildNumber=False, stripSwiftSymbols=True, uploadSymbols=True)
(signing / 'ExportOptions.plist').write_bytes(plistlib.dumps(options))
PY
xcodebuild -exportArchive -archivePath "$archive" \
  -exportOptionsPlist "$signing/ExportOptions.plist" -exportPath "$RUNNER_TEMP/exported"
ipas=("$RUNNER_TEMP/exported/"*.ipa)
test "${#ipas[@]}" -eq 1
test -s "${ipas[0]}"
ditto -x -k "${ipas[0]}" "$RUNNER_TEMP/signed-ipa"
app="$RUNNER_TEMP/signed-ipa/Payload/freetune.app"
if [ -d "$archive/Products/Applications/freetune.app/PlugIns/RecognitionControl.appex" ]; then
  test -d "$app/PlugIns/RecognitionControl.appex"
fi
test ! -e "$app/PlugIns/PlaybackBroadcast.appex"
codesign --verify --deep --strict "$app"
codesign -dv "$app" 2>&1 | grep -Fx 'TeamIdentifier=UDM787462L'
mkdir -p "$RUNNER_TEMP/distribution"
if [ "$DEVICE_PREVIEW" = 'true' ]; then
  ipa_name=FreeTune-Dev.ipa
else
  ipa_name=FreeTune-AppStore.ipa
fi
cp "${ipas[0]}" "$RUNNER_TEMP/distribution/$ipa_name"
cp "$RUNNER_TEMP/source-archive/ios-release-manifest.txt" "$RUNNER_TEMP/distribution/source-manifest.txt"
{
  echo "source=$SOURCE_COMMIT"
  echo "archive_run=$ARCHIVE_RUN_ID"
  echo "signing=Apple Distribution; preview=$DEVICE_PREVIEW; store upload and processing not performed"
  shasum -a 256 "$RUNNER_TEMP/distribution/$ipa_name"
} > "$RUNNER_TEMP/distribution/distribution-manifest.txt"
