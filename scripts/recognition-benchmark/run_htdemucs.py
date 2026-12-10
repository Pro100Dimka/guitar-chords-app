"""Optional offline Linux reference separator. Never called by the app.

The model and audio are supplied locally. No labels, MIDI, metadata lookup or
network access participate in waveform estimation. See SEPARATION.md.
"""

import argparse
import hashlib
import json
import resource
import subprocess
import time
from fractions import Fraction
from pathlib import Path

import numpy as np
import torch
from demucs.apply import TensorChunk
from demucs.htdemucs import HTDemucs
from demucs.states import load_model

CHECKSUM = "34c22ccb381c6f9fdbf324f04e1e2fe21aaaf293f5ded163a162697ff9a02ddd"
FFMPEG = ["ffmpeg", "-nostdin", "-v", "error", "-n"]
MONO = ["-f", "s16le", "-ac", "1", "-ar", "16000"]
STEREO = ["-f", "f32le", "-ac", "2", "-ar", "44100"]


def load(path):
    # Only accept the exact upstream checkpoint, including before unpickling.
    with path.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != CHECKSUM:
            raise ValueError("Expected the official htdemucs_6s checkpoint")
        f.seek(0)
        with torch.serialization.safe_globals([HTDemucs, Fraction]):
            state = torch.load(f, weights_only=True, map_location="cpu")
    model = load_model(state).eval()
    if model.samplerate != 44100 or model.audio_channels != 2:
        raise ValueError("Unexpected model input format")
    return model


def decode(path):
    source = MONO if path.suffix.lower() == ".pcm" else []
    if source and path.stat().st_size % 2:
        raise ValueError("Odd number of bytes in mono s16le file")
    data = subprocess.check_output(FFMPEG + source + ["-i", str(path)] + STEREO + ["-"])
    if not data:
        raise ValueError(f"Empty audio input: {path}")
    return torch.from_numpy(np.frombuffer(data, dtype="<f4").reshape(-1, 2).T.copy())


def windows(length, size):
    # Use all available context on the final window. Spread the final two
    # strides if they would otherwise make nearly identical predictions.
    step = size * 7 // 8
    end = max(0, length - size)
    starts = [*range(0, end, step), end]
    if len(starts) >= 3 and starts[-1] - starts[-2] < step // 2:
        starts[-2] = (starts[-1] + starts[-3]) // 2
    return starts


@torch.inference_mode()
def predict(model, mix):
    n = mix.shape[-1]
    ref = mix.mean(0)
    scale = ref.std(unbiased=n > 1).clamp(min=1e-6)
    x = ((mix - ref.mean()) / scale)[None]
    del ref
    size = int(model.segment * model.samplerate)
    indices = [model.sources.index(name) for name in ("vocals", "guitar")]
    estimates = torch.zeros((len(indices), 2, n))
    total = torch.zeros(n)
    ramp = torch.arange(1, size + 1).float()
    weights = torch.minimum(ramp, ramp.flip(0)) / size
    for start in windows(n, size):
        count = min(size, n - start)
        left = (size - count) // 2
        crop = slice(left, left + count)
        dst = slice(start, start + count)
        frame = TensorChunk(x, start, count).padded(size)
        stems = model(frame)[0, indices, :, crop]
        estimates[..., dst] += stems * weights[crop]
        total[dst] += weights[crop]
    if total.min() <= 0 or not estimates.isfinite().all():
        raise RuntimeError("Incomplete coverage or invalid estimate")
    estimates.div_(total).mul_(scale)
    # Residual preserves the original DC component and unmodelled sounds.
    return {"instrumental": mix - estimates[0], "guitar": estimates[1]}


def run(model, path, out, mp3):
    start = time.monotonic()
    mix = decode(path)
    # Round trips through 44.1 kHz can leave one extra resampling sample.
    # Preserve the exact length of raw inputs, determined before estimation.
    original = path.stat().st_size // 2 if path.suffix.lower() == ".pcm" else None
    trim = ["-af", f"aresample=16000,atrim=end_sample={original}"] if original else []
    result = predict(model, mix)
    profile = {"id": path.stem, "seconds": mix.shape[-1] / model.samplerate}
    del mix
    for label, audio in result.items():
        prefix = f"{path.stem}-{label}"
        gain = max(1, audio.abs().max().item() / 0.99)
        listen = (
            ["-c:a", "libmp3lame", "-b:a", "192k", str(out / f"{prefix}.mp3")]
            if mp3
            else []
        )
        pcm = out / f"{prefix}.pcm"
        subprocess.run(
            FFMPEG + STEREO + ["-i", "-"] + listen + trim + MONO + [str(pcm)],
            input=(audio / gain).T.numpy().astype("<f4").tobytes(),
            check=True,
        )
        written = pcm.stat().st_size // 2
        if (original and written != original) or abs(
            written - profile["seconds"] * 16000
        ) > 1:
            raise RuntimeError(f"Output duration changed: {prefix}")
        profile[label + "_gain"] = 1 / gain
    profile["elapsed"] = time.monotonic() - start
    profile["process_peak_mib"] = (
        resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
    )
    print(json.dumps(profile, ensure_ascii=False), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("inputs", nargs="+", type=Path)
    parser.add_argument("--mp3", action="store_true")
    parser.add_argument("--threads", type=int, default=3)
    args = parser.parse_args()
    if len({p.stem for p in args.inputs}) != len(args.inputs):
        parser.error("Use distinct input stems")
    if args.threads <= 0:
        parser.error("Use a positive thread count")
    torch.set_num_threads(args.threads)
    torch.set_num_interop_threads(1)
    model = load(args.checkpoint)
    args.out.mkdir(parents=True, exist_ok=False)
    for path in args.inputs:
        run(model, path, args.out, args.mp3)


if __name__ == "__main__":
    main()
