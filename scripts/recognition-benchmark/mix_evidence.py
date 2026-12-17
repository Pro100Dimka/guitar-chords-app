"""Experimental stereo transcription proposals, independent of score or reference files."""

import itertools
from collections import defaultdict

import numpy as np
from fretboard import RATE


def channels(stereo):
    left, right = stereo.T
    return [(left + right) * 0.5, (left - right) * 0.5, left, right]


def clusters(predictions):
    # Group by pitch, limiting the whole attack span to prevent chaining repeats.
    by_pitch = defaultdict(list)
    for channel, notes in enumerate(predictions):
        for t, m, end in notes:
            if 33 <= m <= 88 and t < end:
                by_pitch[int(m)].append((t, end, channel))
    rows = []
    for m, events in by_pitch.items():
        batch = []
        for ev in sorted(events):
            if batch and ev[0] - batch[0][0] > 0.065:
                rows.append((m, batch))
                batch = []
            batch.append(ev)
        if batch:
            rows.append((m, batch))
    result = []
    for m, batch in rows:
        direct = [e for e in batch if e[2] < 4]
        if not direct:
            continue
        time = float(np.median([e[0] for e in direct]))
        end = float(np.median([e[1] for e in direct]))
        if end <= time:
            continue
        result.append((time, m, end, *[int(any(z[2] == i for z in batch)) for i in range(5)]))
    return np.asarray(sorted(result), float).reshape(-1, 8)


def spectrum(audio, starts, bins):
    # Retain the complex left/right vector, including phase. Measure the
    # prominence against neighboring bins so broadband hits get little credit.
    n = 2048
    window = np.hanning(n).astype('f')
    idx = starts[:, None] + np.arange(n)
    frame = audio[idx.clip(0, len(audio) - 1)] * window[None, :, None]
    z = np.fft.rfft(frame, n=4096, axis=1)
    row = np.arange(len(bins))[:, None]
    y = z[row, bins]
    level = np.linalg.norm(y, axis=2)
    floor = (
        np.linalg.norm(z[row, bins - 4], axis=2) + np.linalg.norm(z[row, bins + 4], axis=2)
    ) * 0.5
    return y, np.maximum(level - floor, 0)


def features(rows, mix, back, lead, other):
    """Score delayed/filtered copies by per-harmonic projection onto the original."""
    if any(z.shape != mix.shape for z in (back, lead, other)) or mix.ndim != 2 or mix.shape[1] != 2:
        raise ValueError('Aligned stereo audio required')
    out = []
    for first in range(0, len(rows), 128):
        block = rows[first : first + 128]
        starts = np.rint(block[:, 0] * RATE).astype(int)
        hz = 440 * 2 ** ((block[:, 1] - 69) / 12)
        harm = np.arange(1, 6)
        bins = np.rint(hz[:, None] * harm * 4096 / RATE).astype(int)
        x, now = spectrum(mix, starts, bins)
        _, prev = spectrum(mix, starts - 2048, bins)
        fresh = np.maximum(now - prev, 0)
        weights = (fresh + 0.2 * now) / np.sqrt(harm)

        projections = []
        strength = weights.sum(1) + 1e-8
        for audio in (back, lead, other):
            y, power = spectrum(audio, starts, bins)
            aligned = np.sum((y * x.conj()).real, axis=2)
            fraction = aligned / ((np.abs(x) ** 2).sum(2) + 1e-8)
            contribution = weights * fraction.clip(0, 1) * np.minimum(1, power / (now + 1e-6))
            projections.append(contribution.sum(1) / strength)

        out.append(
            np.column_stack(
                projections
                + [
                    fresh.sum(1) / (now.sum(1) + 1e-8),
                    (fresh > 0.1 * now.max(1, keepdims=True)).sum(1),
                ]
            )
        )
    return np.vstack(out) if out else np.empty((0, 5))


def decode(rows, evidence):
    if len(rows) != len(evidence):
        raise ValueError('Missing spectral evidence')
    parts = [[], []]
    for row, values in zip(rows, evidence, strict=True):
        t, m, end, mid, side, left, right, guitar = row
        rhythm, lead, other, rise, harmonics = values
        support = mid + side + left + right
        best = max(rhythm, lead)
        if support < 2 and not guitar:
            continue
        if best < 0.15 or best <= other or rise < 0.2 or harmonics < 2:
            continue
        if min(rhythm, lead) > 0.75 * best:
            continue
        role = int(lead > rhythm)
        parts[role].append((float(t), int(m), float(end)))
    return parts


def reinforce(parts, rows, evidence, grid):
    """Use the stereo proposals to complete previously observed local shapes.

    parts: FreeTune predictions per track in (bar index, 48ths of beat, MIDI).
    Return additions only, leaving accepted attacks and part identities intact.
    """
    from collections import Counter

    times = []
    keys = []
    for b, bar in enumerate(grid['bars']):
        beats = bar['beats']
        for j, (left, right) in enumerate(itertools.pairwise(beats)):
            for h in range(4):
                times.append(left + (right - left) * h / 4)
                keys.append((b, 48 * j + 12 * h))
    slots = {key: i for i, key in enumerate(keys)}
    occupied = set()
    timeline = []
    for part in parts:
        track = defaultdict(set)
        for bar, offset, m in part:
            key = bar, offset
            if key in slots:
                track[slots[key]].add(m)
                occupied.add((slots[key], m))
        timeline.append(track)
    additions = [[] for _ in parts]
    if not times:
        return additions
    pending = {}
    for row, (back, solo, other, rise, harmonics) in zip(rows, evidence, strict=True):
        t, m, _, mid, side, left, right, guitar = row
        support = mid + side + left + right
        k = int(np.searchsorted(times, t))
        if k == len(times) or (k and t - times[k - 1] < times[k] - t):
            k -= 1
        if abs(t - times[k]) > 0.05 or (k, m) in occupied or support < 2:
            continue
        if not guitar and support < 3:
            continue
        if max(back, solo) < 0.12 or max(back, solo) < other or rise < 0.12:
            continue
        for index, track in enumerate(timeline):
            chord = track.get(k, set())
            if index == 0:
                if not chord or len(chord) >= 6 or back <= solo:
                    continue
                # Check a possible missing string against complete nearby shapes.
                others = [
                    track[h]
                    for h in range(k - 16, k + 17)
                    if h != k and h in track and chord <= track[h]
                ]
                if not others or not any(m in shape for shape in others):
                    continue
                if not any(
                    len(shape) <= 6 and m in shape and max(shape) - min(shape) <= 29
                    for shape in others
                ):
                    continue
                value = back * rise * support
            else:
                if chord or not guitar:
                    continue
                # Find repeated melodic surroundings with the same missing note.
                if not any(k + d in track for d in (-2, -1, 1, 2)):
                    continue
                peers = Counter()
                for h, shape in track.items():
                    if not 4 < abs(h - k) <= 64 or len(shape) != 1:
                        continue
                    agreement = sum(
                        bool(track.get(k + d, set()) & track.get(h + d, set()))
                        for d in range(-6, 7)
                        if d
                    )
                    if agreement >= 2:
                        peers.update(shape)
                if peers[m] < 2 or peers[m] != max(peers.values()):
                    continue
                value = (back + solo) * support * rise
            if value > pending.get(k, (0,))[0]:
                pending[k] = (value, index, int(m))
    for k, (_, index, m) in sorted(pending.items()):
        additions[index].append((*keys[k], m))
    return additions
