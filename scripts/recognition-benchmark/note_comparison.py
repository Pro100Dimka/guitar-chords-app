"""Audition notes inferred from current stereo rhythm analysis, without a score."""

import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import gaps_onsets
import numpy as np
import torch
from desktop_ensemble import CACHE, load_riley, prepare_gtp
from gtp_predict import deframe
from playable_preview import Attack, arrange
from scipy.signal import resample_poly
from tabs_preview import RATE, pluck, recordings
from tonal_context import harmonize


@torch.inference_mode()
def activations(model, x, device, *, batch_size=3):
    if batch_size < 1:
        raise ValueError("batch_size must be positive")
    padded = np.pad(x, (0, -len(x) % 160000))
    segments = torch.from_numpy(padded).unfold(0, 160000, 80000)
    results = {}
    start = 0
    while start < len(segments):
        batch = segments[start : start + batch_size]
        try:
            outputs = model(batch.contiguous().to(device))
        except torch.cuda.OutOfMemoryError:
            if len(batch) == 1 or device != "cuda":
                raise
            # Retry only the unprocessed windows, in their original order.
            batch_size = len(batch) // 2
            continue
        for name, output in outputs.items():
            results.setdefault(name, []).extend(output.cpu().numpy())
        start += len(batch)
    return {key: deframe(blocks, len(x)) for key, blocks in results.items()}


def mono(track):
    # Select one consistent downmix for the entire part. Avoid phase cancellation.
    left, right = track.T
    mid = (left + right) * 0.5
    if mid.std() < 0.5 * max(left.std(), right.std()):
        return left.copy() if left.std() > right.std() else right.copy()
    return mid


def releases(onsets, frame, offset):
    # Track each pitch independently; other strings can ring past later attacks.
    notes = []
    next_onset = {}
    for start, pitch, velocity in sorted(onsets, reverse=True):
        k = round(start * 100)
        key = pitch - 21
        stop = min(len(frame), next_onset.get(pitch, len(frame)))
        next_onset[pitch] = k
        if stop <= k:
            continue
        f = frame[k:stop, key]
        off = offset[k:stop, key]
        gate = max(0.09, min(0.38, 0.42 * f[:10].max()))
        quiet = np.flatnonzero((f[4:-2] < gate) & (f[5:-1] < gate) & (f[6:] < gate)) + 4
        finish = int(quiet[0]) if len(quiet) else len(f)
        # An offset vote must coincide with falling pitch activity.
        endings = (
            np.flatnonzero((off[4:finish] > 0.36) & (f[4:finish] < gate * 1.6)) + 4
        )
        if len(endings):
            finish = int(endings[0])
        if finish > 0:
            notes.append((start, (k + finish) / 100, pitch, velocity))
    return notes[::-1]


def infer(x, events, model, attack_model, device, ctx=None, groups_out=None):
    x = x * min(0.98 / max(abs(x).max(), 1e-8), 0.1 / max(x.std(), 1e-8))
    pred = activations(model, x, device)
    frame = pred["frame_output"]
    onset = pred["reg_onset_output"]
    gaps = attack_model(x)[: len(frame)]
    density = 0.65 * onset + 0.35 * gaps
    velocity = pred["velocity_output"]
    strikes = []
    owners = {}
    centers = np.array([round(t * 100) for t, _ in events])
    filtered = groups = 0
    for j, (time, accent) in enumerate(events):
        k = centers[j]
        lo = max(0, k - 5, (k + centers[j - 1]) // 2 + 1 if j else 0)
        hi = min(
            len(frame),
            k + 8,
            (k + centers[j + 1]) // 2 + 1 if j + 1 < len(events) else len(frame),
        )
        if hi <= lo:
            continue
        # Each member of a strum may start a few milliseconds apart.
        segment = (
            density[lo:hi] * np.exp(-0.5 * ((np.arange(lo, hi) - k) / 5) ** 2)[:, None]
        )
        which = segment.argmax(0) + lo
        strength = segment.max(0)
        post = frame[max(0, k) : min(len(frame), k + 10)].max(0)
        before = frame[max(0, k - 9) : max(1, k - 3)].mean(0)
        change = np.maximum(0, post - before)
        score = strength * (0.45 + 0.55 * post) + 0.17 * change
        # A held pitch is not retriggered just because it is still prominent.
        score[(strength < 0.065) & (change < 0.22)] = 0
        score[:15] = 0
        score[76:] = 0
        best = score.max()
        if best < 0.085:
            continue
        chosen = []
        for key in np.argsort(-score):
            if len(chosen) >= 6 or score[key] < max(
                0.085 if not chosen else 0.16, 0.46 * best
            ):
                break
            if post[key] < 0.12 and strength[key] < 0.27:
                continue
            if any(
                abs(int(key) - other) == 1 and score[key] < 0.7 * score[other]
                for other in chosen
            ):
                continue
            chosen.append(int(key))
        voices = harmonize(chosen, score, time, ctx)
        filtered += len(chosen) - len(voices)
        groups += len(chosen) > 1
        chosen = voices
        group = Attack(time, score, strength, post, [])
        for key in chosen:
            at = int(which[key])
            delay = np.clip((at - k) * 0.01, -0.025, 0.045) if len(chosen) > 1 else 0
            amp = (
                (0.3 + 0.7 * accent)
                * (0.4 + 0.6 * velocity[at, key])
                * (score[key] / best) ** 0.4
            )
            strikes.append(
                (
                    float(np.clip(time + delay, lo / 100, (hi - 1) / 100)),
                    key + 21,
                    float(amp) / max(1, len(chosen) ** 0.36),
                )
            )
            owners[strikes[-1][:2]] = group
    if ctx is not None:
        print("polyphonic attacks", groups, "filtered pitches", filtered, flush=True)
    notes = releases(strikes, frame, pred["reg_offset_output"])
    if groups_out is not None:
        for note in notes:
            group = owners[note[0], note[2]]
            if not group.notes:
                groups_out.append(group)
            group.notes.append(note)
    return notes


def render(notes, count):
    result = np.zeros(count, "f")
    bank = recordings()
    for start, end, midi, velocity, *position in notes:
        a = max(0, round(RATE * start))
        b = min(count, round(RATE * end))
        if b <= a:
            continue
        string = (
            position[0]
            if position
            else min(range(len(bank)), key=lambda i: abs(bank[i][0] - midi))
        )
        sample = pluck(string, midi)
        y = sample[: b - a].copy()
        fade = min(len(y), round(0.018 * RATE))
        y[-fade:] *= np.linspace(1, 0, fade)
        result[a : a + len(y)] += velocity * y
    return result


def balance(x):
    blocks = x[: len(x) // 1600 * 1600].reshape(-1, 1600)
    level = np.percentile(np.sqrt((blocks**2).mean(1)), 95)
    gain = 0.17 / max(level, 0.04 * abs(x).max(), 1e-8)
    return 0.93 * np.tanh(x * (gain / 0.93))


def output_audio(original, right, *, compare):
    synth = balance(right)
    if not compare:
        return synth[:, None].astype("<f4")
    left = resample_poly(original, 320, 441)
    return np.column_stack((balance(left), synth)).astype("<f4")


def comparisons(
    audio, parts, dest, ctx=None, *, compare=True, written=None, render_audio=True
):
    device = "cuda" if torch.cuda.is_available() else "cpu"
    with TemporaryDirectory() as tmp:
        prepare_gtp(Path(tmp))
        model = load_riley(CACHE / "guitar-fl.pth").to(device).eval()
        attack_model = gaps_onsets.detector(
            CACHE / "guitar-gaps-paper-version-12200_iterations.pth", device
        )
        groups = []
        for track, events in zip(audio, parts, strict=True):
            original = mono(track)
            groups.append([])
            infer(
                resample_poly(original, 160, 441),
                events,
                model,
                attack_model,
                device,
                ctx,
                groups[-1],
            )
        for i, (track, events, notes) in enumerate(
            zip(audio, parts, arrange(groups, ctx, written=written), strict=True), 1
        ):
            if not render_audio:
                continue
            original = mono(track)
            right = render(notes, (len(original) * 320 + 440) // 441)
            output = output_audio(original, right, compare=compare)
            if not np.isfinite(output).all() or not right.any():
                raise ValueError("Empty or invalid synthesis")
            path = dest / f"Part{i}.mp3"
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
                    str(output.shape[1]),
                    "-i",
                    "-",
                    "-c:a",
                    "libmp3lame",
                    *(["-joint_stereo", "0"] if compare else []),
                    "-b:a",
                    "256k" if compare else "192k",
                    str(path),
                ],
                input=output.tobytes(),
                check=True,
            )
            times = np.array([n[0] for n in notes])
            covered = sum(np.any(abs(times - t) < 0.05) for t, _ in events)
            lengths = [n[1] - n[0] for n in notes]
            print(
                path,
                len(notes),
                "notes",
                covered,
                "of",
                len(events),
                "attacks",
                np.round(np.percentile(lengths, [10, 50, 90]), 3),
                flush=True,
            )
