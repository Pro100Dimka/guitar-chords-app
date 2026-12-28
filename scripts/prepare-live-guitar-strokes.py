"""Make lossless FLAC previews from the recorded downstrokes and upstrokes."""

import base64
import io
import json
import subprocess
import wave
from pathlib import Path

import numpy as np
from audio_asset_codec import pack_flac


ROOT = Path(__file__).resolve().parents[1]
RATE = 22050


def make_wave(recording):
    pcm = subprocess.run(
        [
            "ffmpeg", "-v", "error", "-i", "pipe:0", "-ac", "1", "-ar",
            str(RATE), "-t", "2.6", "-f", "f32le", "pipe:1",
        ],
        input=base64.b64decode(recording["audio"]),
        capture_output=True,
        check=True,
    ).stdout
    signal = np.frombuffer(pcm, dtype="<f4").copy()
    # Leave the original notes and their timing together. Cut leading silence
    # at the acoustic attack so the recording responds like the string voices.
    window = round(RATE * 0.002)
    first = np.abs(signal[:round(RATE * 0.18)])
    envelope = np.convolve(first, np.ones(window) / window, mode="valid")
    candidates = np.flatnonzero(envelope >= max(0.0015, envelope.max() * 0.04))
    if candidates.size:
        signal = signal[max(0, int(candidates[0]) - window):]
    fade_in = min(window, signal.size)
    fade_out = min(round(RATE * 0.19), signal.size)
    signal[:fade_in] *= np.linspace(0, 1, fade_in)
    signal[-fade_out:] *= np.linspace(1, 0, fade_out)
    signal *= min(2.2, 0.88 / max(0.01, np.max(np.abs(signal))))
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as output:
        output.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        output.writeframes(np.rint(signal * 32767).astype("<i2").tobytes())
    return base64.b64encode(buffer.getvalue()).decode("ascii")


def main():
    sources = ROOT / "assets" / "guitar-recordings"
    output = ROOT / "assets" / "guitar-live-strokes"
    output.mkdir(exist_ok=True)
    for path in sorted(sources.glob("*.json")):
        source = json.loads(path.read_text(encoding="utf-8"))
        strokes = {
            direction: pack_flac(make_wave(source[direction][0]), RATE, 1, wav=True)
            for direction in ("down", "up")
        }
        (output / path.name).write_text(json.dumps(strokes, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    main()
