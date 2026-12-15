"""Desktop transport for the embedded models. WAV stems stay stereo on disk."""
import os
from pathlib import Path
import shutil
import subprocess

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
CRATE = ROOT / "android/song-fingerprint"
RATE = 16000


def feature_binary():
    env = os.environ.copy()
    cache = Path("D:/Caches")
    if os.name == 'nt' and (cache/'cargo/bin/cargo.exe').exists():
        env.setdefault('CARGO_HOME', str(cache/'cargo'))
        env.setdefault('RUSTUP_HOME', str(cache/'rustup'))
        env.setdefault('CARGO_TARGET_DIR', str(cache/'rust-target'))
    tools = Path(env.get("CARGO_HOME", Path.home()/".cargo"))/"bin"
    env['PATH'] = str(tools)+os.pathsep+env['PATH']
    cargo = shutil.which("cargo", path=env["PATH"])
    if not cargo:
        raise RuntimeError("Для построения партитуры нужен Cargo (Rust)")
    import json
    output = subprocess.check_output([cargo, "build", "--locked", "--release",
        "--manifest-path", str(CRATE/"Cargo.toml"), "--example", "stem_features",
        "--features", "offline-chords", "--message-format=json-render-diagnostics"], env=env, cwd=ROOT)
    for line in output.splitlines():
        record = json.loads(line)
        if record.get("executable") and record["target"]["name"] == "stem_features":
            return record["executable"]
    raise RuntimeError("Cargo did not produce stem_features")


def pcm(path, *, keep_stereo=False):
    data = subprocess.check_output(["ffmpeg", "-v", "error", "-nostdin", "-i", str(path),
        "-map", "0:a:0", "-ac", "2", "-ar", str(RATE), "-f", "f32le", "-"])
    stereo = np.frombuffer(data, "<f4").reshape(-1, 2)
    # Avoid cancellation in a phase-inverted stem. Only model inputs are mono.
    mono = stereo.mean(1)
    if np.mean(mono**2) < .2*np.mean(stereo**2):
        mono = stereo[:, np.argmax((stereo**2).sum(0))].copy()
    return (mono, stereo) if keep_stereo else mono


def observe(exe, mode, audio):
    samples = np.clip(np.rint(audio*32768), -32768, 32767).astype('<i2')
    data = subprocess.check_output([exe, mode], input=samples.tobytes())
    frames = np.frombuffer(data, '<f4').reshape(-1, 2 if mode == 'beat' else 177)
    if not len(frames) or not np.isfinite(frames).all():
        raise ValueError("Invalid model observations")
    return frames
