"""Find sustained chords and skipped strokes from a phrase of comparable bars."""

from collections import defaultdict

import numpy as np
from fretboard import RATE
from notation import written_bars
from score import validate
from stroke_decisions import pulses


def contrast(side, times):
    # Cosine distance makes the measurement insensitive to level compression.
    # Compare 40 ms preceding the pick window with 40 ms following the grid point.
    at = np.rint(np.asarray(times) * RATE).astype(int)
    samples = side[np.clip(at[:, None] + np.arange(-1280, 640), 0, len(side) - 1)]
    windows = samples.reshape(len(at), 3, 640)[:, ::2]
    bins = abs(np.fft.rfft(windows * np.hanning(640)))[:, :, 3:70]
    a, b = bins[:, 0], bins[:, 1]
    scale = np.linalg.norm(a, axis=1) * np.linalg.norm(b, axis=1)
    return np.where(scale > 1e-6, 1 - (a * b).sum(1) / np.maximum(scale, 1e-6), 0)


def valleys(profile):
    # A single dip can be an upstroke. Require sustained low change bounded
    # by clear attacks, never extending an observation across a bar boundary.
    center = np.median(profile)
    if center <= 0:
        return
    edges = np.flatnonzero(np.diff(np.r_[False, profile < 0.9 * center, False]))
    for start, end in edges.reshape(-1, 2):
        if (
            start
            and end < len(profile)
            and end - start >= 2
            and min(profile[start - 1], profile[end]) > center
        ):
            yield start, end


def pitches(group):
    return {n['midi'] for n in group}


def holds(bars, groups, dead):
    start = 0
    while start < len(bars):
        rows, _, _ = bars[start]
        end = start
        while (
            end < len(bars)
            and len(bars[end][0]) == len(rows)
            and np.mean(bars[end][2] >= 2) >= 0.75
        ):
            end += 1
        if end - start >= 5:
            phrase = bars[start:end]
            profile = np.median([c for _, c, _ in phrase], axis=0)
            for a, b in valleys(profile):
                for pulses_, change, width in phrase:
                    if np.mean(width >= 2) < 0.8 or change[a - 1] <= change[a:b].mean():
                        continue
                    span = pulses_[a - 1 : b + 1]
                    chords = [groups.get(r.tick, []) for r in span]
                    if any(len(g) < 2 for g in chords) or any(r.tick in dead for r in span):
                        continue
                    if any(n['techniques'] for g in chords for n in g):
                        continue
                    if not any(n.get('arranged') for g in chords for n in g):
                        continue
                    if any(r.pitches.max() > 0.25 for r in span[1:-1]):
                        continue
                    if not set.intersection(*(pitches(g) for g in chords[:-1])):
                        continue
                    held = {m % 12 for m in pitches(chords[0])}
                    if any(n['midi'] % 12 not in held for g in chords[1:-1] for n in g):
                        continue
                    yield span
        start = max(end, start + 1)


def missed(bars, groups, predictions):
    for j, (rows, change, width) in enumerate(bars):
        level = np.median(change)
        if level <= 0 or np.mean(width >= 2) < 0.375:
            continue
        peers = [
            w
            for r, c, w in bars[max(0, j - 8) : j + 9]
            if len(r) == len(rows)
            and np.mean(w >= 2) >= 0.375
            and 0.6 * level < np.median(c) < 1.6 * level
        ]
        if len(peers) < 5:
            continue
        support = np.mean(np.asarray(peers) > 0, axis=0)
        for k in range(1, len(rows) - 1):
            if (
                width[k]
                or min(width[k - 1], width[k + 1]) < 2
                or support[k] < 0.75
                or change[k] < level
            ):
                continue
            row = rows[k]
            left = groups[rows[k - 1].tick]
            right = groups[rows[k + 1].tick]
            muted = all(n['techniques'] == ['palmMute'] for n in left + right)
            if not muted and any(n['techniques'] for n in left + right):
                continue
            prev = pitches(left)
            following = pitches(right)
            if muted:
                if prev != following:
                    continue
            elif not (prev & following and prev - following and following - prev):
                continue
            radius = min(0.05, (rows[k + 1].time - rows[k - 1].time) * 0.2)
            heard = set(predictions[abs(predictions[:, 0] - row.time) < radius, 1])
            if not heard & prev:
                continue
            # If the grip changes, the outgoing chord must be independently audible.
            if not muted:
                if len(heard & prev) * 2 < len(prev) or not heard & following:
                    continue
                if not any(row.pitches[m - 21] > 0.25 for m in heard & prev if 21 <= m <= 108):
                    continue
            yield row, True


def review(score, index, stereo, gaps, strums, predictions):
    from drive_attacks import apply_edits

    clock = score.get('clock')
    if (
        not clock
        or stereo is None
        or not len(stereo)
        or clock['pulseTicks'] % 4
        or not len(predictions)
    ):
        return 0, 0
    side = stereo[:, 0] - stereo[:, 1]
    if np.mean(side**2) < max(1e-10, 0.01 * np.mean(stereo**2)):
        return 0, 0
    tr = score['tracks'][index]
    step = clock['pulseTicks'] // 4
    groups = defaultdict(list)
    for n in tr['notes']:
        groups[n['tick']].append(n)
    bars = []
    for bar in clock['bars']:
        rows = list(pulses(bar, step, gaps, strums))
        if not rows:
            return 0, 0
        bars.append(
            (
                rows,
                contrast(side, [r.time for r in rows]),
                np.array([len(groups.get(r.tick, ())) for r in rows]),
            )
        )
    dead = set(tr.get('deadStrokes', ()))
    additions = list(missed(bars, groups, np.asarray(predictions)))
    removed = 0
    for span in holds(bars, groups, dead):
        first, last = span[0].tick, span[-1].tick
        if any(first < t < last and (t - first) % step for t in groups):
            continue
        chord = groups[first]
        end = min(n['start'] for n in groups[last])
        if any(n['end'] > end or n['tick'] + n['ticks'] > last for n in chord):
            continue
        if any(
            n['tick'] < first
            and (n['tick'] + n['ticks'] > first or n['end'] > min(z['start'] for z in chord))
            for n in tr['notes']
        ):
            continue
        # Don't bridge silence or a hard cut between the strokes.
        start_sample = round(min(n['start'] for n in chord) * RATE)
        stop_sample = round(end * RATE)
        if stop_sample <= start_sample or start_sample < 0:
            continue
        energy = np.array(
            [
                np.mean(w**2)
                for w in np.array_split(stereo[start_sample:stop_sample], len(span) * 2)
                if len(w)
            ]
        )
        if not len(energy) or energy.min() <= 0.01 * energy.max():
            continue
        for r in span[1:-1]:
            del groups[r.tick]
            removed += 1
        for n in chord:
            n['ticks'] = last - first
            n['end'] = end
            n['physicalSeconds'] = end - n['start']
    if removed:
        tr['notes'] = [n for t in sorted(groups) for n in groups[t]]
        tr['bars'] = written_bars(tr['notes'], clock['bars'])
        validate(score)
    added, _ = apply_edits(score, index, groups, step, additions)
    return added, removed
