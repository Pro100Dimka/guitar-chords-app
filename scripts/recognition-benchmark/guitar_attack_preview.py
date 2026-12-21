"""Stage one. Listen for new attacks in a separated guitar signal, with optional mix context."""

import argparse
import subprocess
from pathlib import Path
from time import perf_counter

import numpy as np
from scipy.fft import rfft
from scipy.ndimage import gaussian_filter1d, maximum_filter1d, uniform_filter1d
from scipy.signal import find_peaks

RATE = 16000
HOP = 80
FPS = RATE // HOP


def read(path, seconds):
    data = subprocess.check_output(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-i",
            str(path),
            *([] if seconds is None else ["-t", str(seconds)]),
            "-map",
            "0:a:0",
            "-ac",
            "2",
            "-ar",
            str(RATE),
            "-f",
            "f32le",
            "-",
        ]
    )
    return np.frombuffer(data, "<f4").reshape(-1, 2)


def features(audio):
    """Sum stereo power rather than cancelling out-of-phase strings."""
    n = 512
    padded = np.pad(audio, ((n // 2, n // 2), (0, 0)))
    frames = np.lib.stride_tricks.sliding_window_view(padded, n, axis=0)[::HOP]
    win = np.hanning(n).astype("f")
    mag = np.empty((len(frames), n // 2 - 1), dtype="f")
    for j in range(0, len(frames), 512):
        x = rfft(frames[j : j + 512] * win, axis=-1)[:, :, 2:]
        mag[j : j + len(x)] = np.sqrt(abs(x[:, 0]) ** 2 + abs(x[:, 1]) ** 2)
    level = np.linalg.norm(mag, axis=1)
    ref = max(np.percentile(level, 96), level.max() * 0.12, 1e-12)
    level /= ref
    spectrum = np.log1p(mag * (55 / ref))
    # A moving partial is not a new note. Require new energy relative to
    # neighbouring bins as well as the same frequency in the previous frame.
    wide = maximum_filter1d(spectrum, 3, axis=1)
    earlier = np.maximum(0, np.arange(len(wide)) - 4)
    change = np.maximum(spectrum - wide[earlier], 0)
    exact = np.maximum(spectrum - spectrum[earlier], 0)
    change += 0.22 * exact
    # Separate frequency bands keep a narrow resonant peak from winning alone.
    bands = np.stack(
        [
            change[:, a:b].mean(axis=1)
            for a, b in [(0, 10), (10, 32), (32, 96), (96, 255)]
        ],
        axis=1,
    )
    novelty = (
        bands.mean(axis=1)
        + np.sqrt((bands[:, 0] + bands[:, 1]) * (bands[:, 2] + bands[:, 3])) * 0.25
    )
    return gaussian_filter1d(novelty, 1.0), level


def pulse_support(mix):
    """Soft local pulse evidence only. No grid events, meter or fixed BPM."""
    curve, _ = features(mix)
    curve = np.maximum(curve - uniform_filter1d(curve, 41), 0)
    evidence = np.zeros_like(curve)
    weight = np.zeros_like(curve)
    for center in range(0, len(curve), FPS):
        a = max(0, center - 4 * FPS)
        b = min(len(curve), center + 4 * FPS)
        y = curve[a:b]
        if len(y) < 2 * FPS:
            continue
        corr = np.correlate(y, y, "full")[len(y) - 1 :]
        peaks = find_peaks(corr)[0]
        peaks = peaks[(peaks >= FPS * 0.25) & (peaks <= FPS)]
        if not len(peaks) or corr[0] <= 0:
            continue
        lag = peaks[np.argmax(corr[peaks] + 0.5 * corr[2 * peaks])]
        phase = np.arange(len(y)) % lag
        profile = np.bincount(phase, weights=y, minlength=lag)
        profile = gaussian_filter1d(profile, 4, mode="wrap")
        w = np.maximum(0, 1 - abs(np.arange(a, b) - center) / (4 * FPS))
        evidence[a:b] += (
            w
            * profile[phase]
            / max(profile.max(), 1e-9)
            * min(1, 3 * corr[lag] / corr[0])
        )
        weight[a:b] += w
    return evidence / np.maximum(weight, 1e-8)


def recurrence(curve):
    """Estimate repetition only from local transient evidence, not a preset pattern."""
    votes = np.zeros_like(curve)
    weight = np.zeros_like(curve)
    frame = np.arange(len(curve))
    for center in range(0, len(curve), FPS):
        a = max(0, center - 3 * FPS)
        b = min(len(curve), center + 3 * FPS)
        y = curve[a:b]
        if len(y) < FPS:
            continue
        y = gaussian_filter1d(np.minimum(y, 1.4), 1.5)
        y -= np.mean(y)
        corr = np.correlate(y, y, "full")[len(y) - 1 :]
        lags = find_peaks(corr)[0]
        lags = lags[(lags >= 16) & (lags <= FPS * 0.8)]
        if not len(lags) or corr[0] <= 0:
            continue
        # Prefer intervals with multiple independent repetitions.
        metric = np.zeros(len(lags))
        for n in (1, 2, 3):
            metric += (
                maximum_filter1d(corr, 1 + 2 * n)[np.minimum(n * lags, len(corr) - 1)]
                / n
            )
        lag = lags[np.argmax(metric)]
        strength = np.clip(metric.max() / corr[0], 0, 1)
        w = np.maximum(0, 1 - abs(frame[a:b] - center) / FPS)
        evidence = np.zeros_like(y)
        total = np.zeros_like(y)
        wide = maximum_filter1d(np.minimum(curve[a:b], 1.3), 9)
        for n in (1, 2, 3, 4):
            d = lag * n
            if d >= len(y):
                break
            evidence[:-d] += wide[d:]
            evidence[d:] += wide[:-d]
            total[:-d] += 1
            total[d:] += 1
        votes[a:b] += w * strength * evidence / np.maximum(total, 1)
        weight[a:b] += w
    return votes / np.maximum(weight, 1e-8)


def attacks(audio, support=None):
    novelty, level = features(audio)
    if not np.any(novelty):
        return []
    # Compute a local background without the candidate transient.
    mean = uniform_filter1d(novelty, 61)
    fresh = np.maximum(0, novelty - mean)
    local = maximum_filter1d(fresh, 2 * FPS + 1)
    baseline = np.percentile(fresh, 98)
    post = maximum_filter1d(level, 13, origin=-6)
    previous = np.maximum(0, np.arange(len(level)) - 7)
    rise = np.maximum(0, post - level[previous]) / (post + 0.1)
    score = fresh / (mean + 0.17 * local + 0.1 * baseline + 1e-10)
    score *= np.sqrt(post / (post + 0.22)) * (1 + 0.55 * rise)
    if support is not None:
        score *= 1 + 0.14 * np.interp(
            np.arange(len(score)), np.arange(len(support)), support
        )
    stable = uniform_filter1d(level, 31)
    foreground = np.minimum(1, stable / (0.66 * np.percentile(stable, 85) + 1e-8))
    # Compression can keep the level nearly constant through a succession
    # of attacks. Weight recurrences most in sustained loud passages.
    steadiness = uniform_filter1d(
        (stable > 0.72 * np.percentile(stable, 85)).astype("f"), FPS
    )
    vote = recurrence(score)
    score = (
        score + (0.56 + 0.95 * steadiness) * vote * np.minimum(1, score / 0.36)
    ) * foreground**1.5
    peaks = find_peaks(score, height=0.65, distance=16, prominence=0.3)[0]
    return [
        (float(t / FPS), float(min(1, post[t]) ** 0.55))
        for t in peaks
        if post[t] > 0.09
    ]


def render(audio, events, path):
    x = audio.copy()
    x *= 0.19 / max(np.percentile(np.abs(x[::8]), 96), 1e-7)
    t = np.arange(round(0.064 * RATE)) / RATE
    tap = (
        0.85 * np.sin(2 * np.pi * 630 * t) + 0.4 * np.sin(2 * np.pi * 1510 * t)
    ) * np.exp(-68 * t)
    for sec, velocity in events:
        i = round(sec * RATE)
        y = x[i : i + len(tap)]
        y += tap[: len(y), None] * (0.42 + 0.38 * velocity)
    x *= 0.96 / max(1, np.max(np.abs(x)))
    subprocess.run(
        [
            "ffmpeg",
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
            "-ar",
            "44100",
            "-b:a",
            "192k",
            str(path),
        ],
        input=x.astype("<f4").tobytes(),
        check=True,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("guitar", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--mix", type=Path)
    parser.add_argument("--seconds", type=float, default=50)
    args = parser.parse_args()
    t0 = perf_counter()
    audio = read(args.guitar, args.seconds)
    mix = read(args.mix, args.seconds) if args.mix else None
    t1 = perf_counter()
    events = attacks(audio, pulse_support(mix) if mix is not None else None)
    t2 = perf_counter()
    render(audio, events, args.output)
    print(
        len(events),
        "attacks; analysis",
        round(t2 - t1, 3),
        "s; total",
        round(perf_counter() - t0, 3),
        "s",
    )
