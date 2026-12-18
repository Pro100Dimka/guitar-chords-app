"""Recover soft strums inside established bursts, without creating a chord from scratch."""

from collections import defaultdict

import numpy as np
from drive_attacks import apply_edits
from fretboard import RATE
from stroke_decisions import pulses


def impact(x, t):
    # Phase extrapolation predicts the continuation of sustained partials.
    k = round(t * RATE)
    if k < 1600 or k + 1600 > len(x):
        return 0.0
    frames = np.lib.stride_tricks.sliding_window_view(x[k - 1600 : k + 1600], 480)[::80]
    spec = np.fft.rfft(frames * np.hanning(480))[:, 3:190]
    mag = abs(spec)
    phase = spec / (mag + 1e-8)
    continuation = mag[1:-1] * phase[1:-1] ** 2 * phase[:-2].conj()
    rise = abs(spec[2:] - continuation) * (mag[2:] > mag[1:-1])
    novelty = (rise / (mag.mean(0) + 0.05)).mean(1)
    peak = novelty[9:22].max()
    if peak < 0.05:
        return 0.0
    return float(peak / max(np.median(novelty), 1e-6))


def shared_strings(votes, left, right):
    stable = set.intersection(*votes)
    if len(stable) < 3 or 3 * len(stable) < 2 * len(set.union(*votes)):
        return set()
    # Only re-pick pitches that are present in the neighbouring grips.
    return stable & left & right


def muted_pair(group):
    if not group or not all(n['techniques'] == ['palmMute'] for n in group):
        return ()
    pitches = sorted(n['midi'] for n in group)
    if len(pitches) not in (2, 3) or pitches[1] != pitches[0] + 7:
        return ()
    if len(pitches) == 3 and pitches[2] != pitches[0] + 12:
        return ()
    return tuple(pitches[:2])


def heard(predictions, at, radius):
    return set(predictions[abs(predictions[:, 0] - at) < radius, 1])


def candidates(rows, groups, step, stereo, predictions):
    mono = stereo.mean(1)
    for bar in rows:
        for j, r in enumerate(bar):
            t = r.tick
            if t in groups:
                continue
            center = round(r.time * RATE)
            if center < 0 or center >= len(stereo):
                continue
            # A strong run of strokes can mask a soft one on a held grip.
            left = groups.get(t - step, [])
            right = groups.get(t + step, [])
            if j >= 3 and j + 1 < len(bar) and left and right and not groups.get(t + 2 * step):
                around = bar[j - 3 : j] + [bar[j + 1]]
                if any(
                    not groups.get(u.tick) or u.sweep <= 0.5 or u.polyphony() < 2 for u in around
                ):
                    continue
                if any(set(n['techniques']) - {'letRing'} for u in around for n in groups[u.tick]):
                    continue
                radius = min(0.055, (r.time - around[-2].time) * 0.45)
                votes = [heard(predictions, u.time, radius) for u in around]
                chosen = shared_strings(
                    votes, {n['midi'] for n in left}, {n['midi'] for n in right}
                )
                chosen -= {n['midi'] for n in left if n['techniques']}
                if len(chosen) < 2:
                    continue
                half = round(radius * RATE)
                if not np.any(stereo[max(0, center - half) : center + half]):
                    continue
                if (
                    not chosen & heard(predictions, r.time, radius)
                    and max(impact(ch, r.time) for ch in stereo.T) < 1.25
                ):
                    continue
                yield step, r, chosen
            elif not left and not right:
                # Look for a regular muted pulse at half the subdivision rate.
                gap = 2 * step
                previous = groups.get(t - gap)
                pair = muted_pair(previous)
                if not pair or not groups.get(t + gap):
                    continue
                if any(n['techniques'] not in ([], ['palmMute']) for n in groups[t + gap]):
                    continue
                if any(groups.get(t - u * step) for u in (3, 5)):
                    continue
                if any(muted_pair(groups.get(t - u * gap)) != pair for u in (2, 3)):
                    continue
                if impact(mono, r.time) < 1.5:
                    continue
                yield gap, r, set(pair)


def review(score, index, stereo, gaps, strums, predictions):
    clock = score.get('clock')
    if (
        not clock
        or stereo is None
        or clock['pulseTicks'] < 4
        or clock['pulseTicks'] % 4
        or not len(predictions)
    ):
        return 0
    tr = score['tracks'][index]
    if not tr['notes']:
        return 0
    step = clock['pulseTicks'] // 4
    groups = defaultdict(list)
    for n in tr['notes']:
        groups[n['tick']].append(n)
    bars = [list(pulses(b, step, gaps, strums)) for b in clock['bars']]
    dead = set(tr.get('deadStrokes', ()))
    edits = defaultdict(dict)
    for gap, row, chosen in candidates(bars, groups, step, stereo, np.asarray(predictions)):
        if any(row.tick + offset in dead for offset in range(-gap, gap + 1, step)):
            continue
        edits[gap][row.tick] = (row, chosen)
    count = 0
    for gap, batch in edits.items():
        added, _ = apply_edits(
            score,
            index,
            groups,
            gap,
            [(r, True) for r, _ in batch.values()],
            contacts={t: ms for t, (_, ms) in batch.items()},
        )
        count += added
    return count
