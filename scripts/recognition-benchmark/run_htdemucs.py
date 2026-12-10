"""Optional offline Linux reference separator. Never called by the app.

The model and audio are supplied locally. No labels, MIDI, metadata lookup or
network access participate in waveform estimation. See SEPARATION.md.

For a smaller CPU run add --low-memory --threads 1. This changes the model
context to 3.8 seconds, so treat it as a separate experiment. Staging uses
temporary storage in the output directory (three stereo float32 streams).
Measure one recording per process for independent Linux peak RSS figures.
Timing includes decode, inference and encoding, but excludes model loading.
"""

import argparse
import hashlib
import json
import resource
import subprocess
import tempfile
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


@torch.inference_mode()
def stream_predictions(model, mix):
    """Emit finalized overlap-add blocks in time order, retaining just one window.

    The low-memory experiment pads raw stereo before applying the single
    recording-wide offset/scale. Never renormalize individual windows.
    """
    n = mix.shape[-1]
    size = int(model.segment * model.samplerate)
    if n == 0 or size < 2:
        raise ValueError("Audio and prediction windows must be nonempty")
    ref = mix.mean(0)
    bias = ref.mean()
    scale = ref.std(unbiased=n > 1).clamp(min=1e-6)
    del ref
    indices = [model.sources.index(name) for name in ("vocals", "guitar")]
    ramp = torch.arange(1, size + 1).float()
    weights = torch.minimum(ramp, ramp.flip(0)) / size
    summed = torch.zeros((2, 2, size))
    total = torch.zeros(size)
    starts = windows(n, size)
    written = 0
    for i, start in enumerate(starts):
        count = min(size, n - start)
        left = (size - count) // 2
        crop = slice(left, left + count)
        frame = TensorChunk(mix[None], start, count).padded(size)
        stems = model((frame - bias) / scale)[0, indices, :, crop]
        summed[..., :count] += stems * weights[crop]
        total[:count] += weights[crop]
        # The next stride can shrink near the end. Only retire the prefix
        # that will never receive a contribution from another window.
        length = starts[i + 1] - start if i + 1 < len(starts) else count
        if start != written or length <= 0 or total[:length].min() <= 0:
            raise RuntimeError("Incomplete overlap-add coverage")
        block = summed[..., :length] * (scale / total[:length])
        block[0] = mix[:, start : start + length] - block[0]
        if not block.isfinite().all():
            raise RuntimeError("Invalid source estimate")
        yield block
        written += length
        if written < n:
            summed = torch.roll(summed, -length, -1)
            summed[..., size - length :] = 0
            total = torch.roll(total, -length)
            total[size - length :] = 0
    if written != n:
        raise RuntimeError("Source duration changed")


def run_low_memory(model, path, out, mp3):
    """Disk-backed stereo input and projections, timed from decode to final files."""
    start = time.monotonic()
    cpu_start = time.process_time()
    source = MONO if path.suffix.lower() == ".pcm" else []
    if source and path.stat().st_size % 2:
        raise ValueError("Odd number of bytes in mono s16le file")
    original = path.stat().st_size // 2 if source else None
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        work = Path(tmp)
        decoded = work / "input.f32"
        subprocess.run(
            FFMPEG + source + ["-i", str(path)] + STEREO + [str(decoded)], check=True
        )
        if not decoded.stat().st_size or decoded.stat().st_size % 8:
            raise ValueError(f"Empty or incomplete stereo input: {path}")
        mix = torch.from_numpy(
            np.memmap(decoded, mode="c", dtype="<f4").reshape(-1, 2).T
        )
        frames = mix.shape[-1]
        labels = ("instrumental", "guitar")
        paths = [work / f"{label}.f32" for label in labels]
        peaks = [0.0, 0.0]
        blocks = 0
        inference_start = time.monotonic()
        with paths[0].open("wb") as instrumental, paths[1].open("wb") as guitar:
            for block in stream_predictions(model, mix):
                blocks += 1
                for i, dest in enumerate((instrumental, guitar)):
                    peaks[i] = max(peaks[i], block[i].abs().max().item())
                    waveform = block[i].T.contiguous().numpy()
                    waveform.astype("<f4", copy=False).tofile(dest)
        del mix
        duration = frames / model.samplerate
        profile = {
            "id": path.stem,
            "low_memory": True,
            "seconds": duration,
            "segment_seconds": float(model.segment),
            "threads": torch.get_num_threads(),
            "input_stereo_frames": frames,
            "windows": blocks,
            "separation_and_spool_elapsed": time.monotonic() - inference_start,
        }
        for label, scratch, peak in zip(labels, paths, peaks):
            if scratch.stat().st_size != frames * 8:
                raise RuntimeError(f"Incomplete stereo projection: {label}")
            prefix = f"{path.stem}-{label}"
            # The same file-wide attenuation feeds both encoders, including
            # windows before the loudest peak. No MP3 round trip for analysis.
            gain = 1 / max(1, peak / 0.99)
            volume = f"volume={gain}"
            listen = (
                [
                    "-af", volume,
                    "-c:a", "libmp3lame",
                    "-b:a", "192k",
                    str(out / f"{prefix}.mp3"),
                ]
                if mp3
                else []
            )
            pcm = out / f"{prefix}.pcm"
            filters = volume
            if original:
                filters += f",aresample=16000,atrim=end_sample={original}"
            subprocess.run(
                FFMPEG
                + STEREO
                + ["-i", str(scratch)]
                + listen
                + ["-af", filters]
                + MONO
                + [str(pcm)],
                check=True,
            )
            written = pcm.stat().st_size // 2
            if (original and written != original) or abs(written - duration * 16000) > 1:
                raise RuntimeError(f"Output duration changed: {prefix}")
            profile[label + "_gain"] = gain
            profile[label + "_pcm_frames"] = written
    profile["elapsed"] = time.monotonic() - start
    profile["process_cpu_seconds_excluding_ffmpeg"] = time.process_time() - cpu_start
    # Real-time factor is wall time per input second, not per overlap-add
    # frame or MP3 channel. Peak RSS is a process high-water mark on Linux.
    profile["real_time_factor"] = profile["elapsed"] / duration
    profile["audio_seconds_per_wall_second"] = duration / profile["elapsed"]
    profile["process_peak_mib"] = (
        resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
    )
    print(json.dumps(profile, ensure_ascii=False), flush=True)
    return profile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("inputs", nargs="+", type=Path)
    parser.add_argument("--mp3", action="store_true")
    parser.add_argument("--threads", type=int, default=3)
    parser.add_argument(
        "--low-memory", action="store_true",
        help="Use 3.8 s context and disk-backed overlap-add instead of the reference path",
    )
    args = parser.parse_args()
    if len({p.stem for p in args.inputs}) != len(args.inputs):
        parser.error("Use distinct input stems")
    if args.threads <= 0:
        parser.error("Use a positive thread count")
    torch.set_num_threads(args.threads)
    torch.set_num_interop_threads(1)
    model = load(args.checkpoint)
    runner = run
    if args.low_memory:
        model.use_train_segment = False
        model.segment = 3.8
        runner = run_low_memory
    args.out.mkdir(parents=True, exist_ok=False)
    for path in args.inputs:
        runner(model, path, args.out, args.mp3)


if __name__ == "__main__":
    main()
