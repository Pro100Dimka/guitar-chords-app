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
control_binary = (control / control_info['CFBundleExecutable']).read_bytes()
# Xcode's simulator debug executable can be a launcher for a companion dylib.
debug_library = control / (control_info['CFBundleExecutable'] + '.debug.dylib')
if control_info.get('DTPlatformName') == 'iphonesimulator' and debug_library.is_file():
    control_binary = debug_library.read_bytes()
assert b'_notify_get_state' in control_binary, 'Control cannot read the listening indicator'
for target in (app, control):
    assert b'PickStreaks' in (target / 'Assets.car').read_bytes(), f'Missing pick symbol in {target.name}'
    actions = (target / 'Metadata.appintents' / 'extract.actionsdata').read_bytes()
    assert b'RecognizeSongIntent' in actions and b'StopRecognitionIntent' in actions
    assert b'OpenRecognitionIntent' in actions, f'Missing recognition intent in {target.name}'
for key in ('CFBundleVersion', 'CFBundleShortVersionString'):
    assert control_info[key] == info[key]
assert not info.get('CFBundleURLTypes')
assert info.get('NSSupportsLiveActivities') is True
assert info.get('UIBackgroundModes') == ['audio']
binary = (app / info['CFBundleExecutable']).read_bytes()
assert b'_notify_set_state' in binary, 'App cannot publish the listening indicator'
assert b'SongRecognition' in binary
assert b'recognizeMicrophone:rejecter:' in binary
assert b'consumeResult:resolver:rejecter:' in binary
assert b'consumeLaunchURL:rejecter:' in binary
