from pathlib import Path
import plistlib
import sys


app = Path(sys.argv[1])
if any(app.rglob("*.a")):
    raise SystemExit("Static libraries are not allowed in the iOS app bundle")
assert (app / "notation-symbols.LICENSE.txt").stat().st_size > 0
assert not (app / "PlugIns" / "PlaybackBroadcast.appex").exists()
info = plistlib.loads((app / 'Info.plist').read_bytes())
control = app / 'PlugIns' / 'RecognitionControl.appex'
control_info = plistlib.loads((control / 'Info.plist').read_bytes())
assert control_info['CFBundleIdentifier'] == info['CFBundleIdentifier'] + '.RecognitionControl'
assert control_info['NSExtension']['NSExtensionPointIdentifier'] == 'com.apple.widgetkit-extension'
assert (control / control_info['CFBundleExecutable']).stat().st_size > 0
assert (control / 'Assets.car').stat().st_size > 0, 'Missing Control Center symbol catalog'
for target in (app, control):
    actions = (target / 'Metadata.appintents' / 'extract.actionsdata').read_bytes()
    assert b'OpenRecognitionIntent' in actions, f'Missing recognition intent in {target.name}'
for key in ('CFBundleVersion', 'CFBundleShortVersionString'):
    assert control_info[key] == info[key]
assert not info.get('CFBundleURLTypes')
assert not info.get('NSSupportsLiveActivities')
assert not info.get('UIBackgroundModes')
binary = (app / info['CFBundleExecutable']).read_bytes()
assert b'SongRecognition' in binary
assert b'recognizeMicrophone:rejecter:' in binary
assert b'consumeLaunchURL:rejecter:' in binary
