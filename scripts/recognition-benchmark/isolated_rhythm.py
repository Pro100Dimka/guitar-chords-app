"""Preview independent attacks from a cached stereo DeFormer pair and original mix."""

import argparse
import subprocess
from pathlib import Path
from time import perf_counter

import numpy as np
import torch
from guitar_attack_preview import features, read
from guitar_pulse_preview import track
from mix_guitar_rhythm import analysis_gain, rhythm
from scipy.fft import rfft
from scipy.ndimage import gaussian_filter1d, uniform_filter1d
from scipy.signal import resample_poly
from strum_detector import detector

RATE = 44100


def consistent_pulse(ticks, peaks, fps):
    """Reject local subdivision switches only for a phase-locked recording."""
    from scipy.fft import next_fast_len

    if len(ticks) < 64 or not np.any(peaks):
        return ticks
    fast, slow = np.percentile(np.diff(ticks), [10, 90])
    if slow < 1.12 * fast or fast <= 0:
        return ticks
    # A single period should explain pulses and their subdivisions across
    # the whole mix. Include both observed rates even if faster ticks
    # outnumber slower ones over equally long passages.
    size = next_fast_len(16 * len(peaks))
    spectrum = rfft(peaks, size)
    strength = abs(spectrum) / peaks.sum()
    bins = np.arange(
        max(1, int(0.96 * size / (fps * slow))),
        min(len(spectrum) // 4, int(1.04 * size / (fps * fast)) + 1),
    )
    if not len(bins):
        return ticks
    scores = strength[bins] + strength[2 * bins] + 0.75 * strength[4 * bins]
    best = bins[scores.argmax()]
    if strength[best] < 0.05 or strength[2 * best] < 0.2:
        return ticks
    # Check phase independently in successive phrases. A genuine tempo
    # change can have strong local peaks but will drift against this clock.
    period = size / (fps * best)
    harmonic = 2 if strength[2 * best] > strength[best] else 1
    phase = -np.angle(spectrum[harmonic * best]) / (2 * np.pi)
    angles = np.arange(len(peaks)) * (harmonic * best / size) - phase
    aligned = peaks * np.exp(2j * np.pi * angles)
    sections = 2 * max(2, len(ticks) // 64)
    previous = None
    for energy, match in zip(
        np.array_split(peaks, sections), np.array_split(aligned, sections), strict=True
    ):
        current = match.sum()
        if energy.sum() and current.real < 0.05 * energy.sum():
            return ticks
        # A phase jump can masquerade as a small speed drift in the global
        # spectrum. Adjacent phrases must agree to within a quarter cycle.
        if previous is not None and (previous.conjugate() * current).real < 0:
            return ticks
        previous = current
    # Select the half-beat nearest the full-beat accent, including pickups.
    accent = -np.angle(spectrum[best]) / (2 * np.pi)
    offset = (phase + round(harmonic * accent - phase)) / harmonic
    first = offset + round(ticks[0] / period - offset)
    if first < 0:
        first += 1
    return period * np.arange(
        first, min(ticks[-1] / period + 0.5, len(peaks) / (fps * period))
    )


def audio_clock(mix):
    curve, _ = features(mix)
    novelty = np.maximum(curve - uniform_filter1d(curve, 41), 0)
    peaks = gaussian_filter1d(novelty, 2)[::4]
    baseline = np.maximum(uniform_filter1d(peaks, 151), 0.1 * np.percentile(peaks, 85))
    z = peaks / np.maximum(baseline, 1e-12)
    ticks = track(np.column_stack((np.minimum(z, 7) - 3, np.full_like(z, -10))))
    return consistent_pulse(ticks, np.minimum(z, 7), 50)


def presence(pair):
    """Check relative energy and independently audible frequencies before gain."""
    size = 800  # 50 ms
    frames = np.pad(pair, ((0, 0), (0, -pair.shape[1] % size), (0, 0)))
    frames = frames.reshape(2, -1, size, 2)
    window = np.hanning(size).astype("f")
    power = abs(rfft(frames * window[None, None, :, None], axis=2)[:, :, 3:]) ** 2
    total = power.sum((2, 3))
    distinct = np.where(power > power[::-1], power, 0).sum((2, 3))
    reference = max(np.percentile(total.max(0), 95), total.max() * 0.01)
    # A quiet part can coexist with a loud one if it has its own spectral peaks.
    return (total > reference * 0.001) & (distinct > 0.04 * total)


def analyze(stereo, present, ticks, detect):
    if not present.any():
        return []
    x = stereo * analysis_gain(stereo)
    events = rhythm(x, detect(x.mean(1)), ticks)
    return [
        (t, v)
        for t, v in events
        if 0 <= t < len(x) / 16000 and present[int(t * 20) : int(t * 20) + 2].any()
    ]


def export(source, events, gain, path):
    audio = source * gain
    t = np.arange(round(0.064 * RATE)) / RATE
    tap = (
        0.85 * np.sin(2 * np.pi * 630 * t) + 0.4 * np.sin(2 * np.pi * 1510 * t)
    ) * np.exp(-68 * t)
    for sec, velocity in events:
        i = round(sec * RATE)
        target = audio[i : i + len(tap)]
        target += tap[: len(target), None] * (0.44 + 0.36 * velocity)
    audio *= 0.94 / max(1, abs(audio).max())
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-v",
            "error",
            "-n",
            "-f",
            "f32le",
            "-ar",
            str(RATE),
            "-ac",
            "2",
            "-i",
            "-",
            "-b:a",
            "192k",
            str(path),
        ],
        input=audio.astype("<f4", copy=False).tobytes(),
        check=True,
    )


def preview(cache, mix, output, detect):
    start = perf_counter()
    sources = np.load(cache)
    if sources.shape != (2, RATE * 30, 2) or not np.isfinite(sources).all():
        raise ValueError("Expected two finite 30 s stereo sources at 44.1 kHz")
    original = read(mix, 30)
    if len(original) != 480000:
        raise ValueError("Incomplete mix")
    loaded = perf_counter()
    pair = np.stack([resample_poly(x, 160, 441, axis=0) for x in sources])
    masks = presence(pair)
    ticks = audio_clock(original)
    results = [analyze(x, mask, ticks, detect) for x, mask in zip(pair, masks)]
    analyzed = perf_counter()
    output.mkdir(parents=True, exist_ok=True)
    common = max(np.percentile(abs(sources[:, ::8]), 96), 1e-12)
    for name, x, events in zip(("Acoustic", "Electric"), sources, results):
        # Limit monitor gain on nearly empty stems. Never add the other source.
        gain = 0.20 / max(np.percentile(abs(x[::8]), 96), common / 4, abs(x).max() / 3)
        export(x, events, gain, output / (name + ".mp3"))
        print(name, len(events), [round(t, 3) for t, _ in events])
    print(
        output,
        "pulse",
        len(ticks),
        "read/analysis/export",
        np.round([loaded - start, analyzed - loaded, perf_counter() - analyzed], 3),
        flush=True,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--song",
        nargs=3,
        action="append",
        type=Path,
        required=True,
        metavar=("PAIR", "MIX", "OUTPUT"),
    )
    args = parser.parse_args()
    torch.set_num_threads(2)
    model = detector(
        Path.home() / ".cache/freetune-stems/pc-ensemble-v1/strum.ckpt",
        "cuda" if torch.cuda.is_available() else "cpu",
    )
    for song in args.song:
        preview(*song, model)
