from pathlib import Path
import plistlib
import sys


app = Path(sys.argv[1])
assert (app / "notation-symbols.LICENSE.txt").stat().st_size > 0
assert not (app / "PlugIns" / "PlaybackBroadcast.appex").exists()
assert not (app / "PlugIns" / "RecognitionControl.appex").exists()
info = plistlib.loads((app / 'Info.plist').read_bytes())
assert not info.get('CFBundleURLTypes')
assert not info.get('NSSupportsLiveActivities')
assert not info.get('UIBackgroundModes')
binary = (app / info['CFBundleExecutable']).read_bytes()
assert b'SongRecognition' in binary
assert b'recognizeMicrophone:rejecter:' in binary
