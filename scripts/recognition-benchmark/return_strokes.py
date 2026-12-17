"""Experimental strum comparison. Apply to a decoded score before rebuilding bars."""

from bisect import bisect_left
from collections import Counter, defaultdict

import numpy as np
from fretboard import release
from joint_strums import chord_classes
from string_sweep import apply_run, positions


def _return_strokes(track, clock, predictions, strokes, gaps):
    groups = defaultdict(list)
    for n in track['notes']:
        groups[n['tick']].append(n)
    ticks = sorted(groups)
    pulse = clock['pulseTicks']
    times = [float(np.median([n['start'] for n in groups[t]])) for t in ticks]
    # Rapid, regularly spaced strokes may alternate. Restart after a gap
    # and leave metrically strong beats and confirmed bass attacks intact.
    step = 0
    kept = []
    order = sorted(predictions)
    starts = [p[0] for p in order]
    for i, tick in enumerate(ticks):
        g = sorted(groups[tick], key=lambda n: n['midi'])
        t = times[i]
        interval = tick - ticks[i - 1] if i else 0
        if (
            not i
            or t - times[i - 1] > 0.34
            or (i > 1 and interval > 1.55 * (ticks[i - 1] - ticks[i - 2]))
        ):
            step = 0
        else:
            step += 1
        j = round(t * 100)
        w = slice(max(0, j - 5), j + 6)
        down, up, mute = strokes[w].max(axis=0)
        if not (
            step % 2
            and tick % pulse
            and len(g) >= 3
            and max(down, up) > max(0.3, mute)
            and len(groups[ticks[i - 1]]) >= 2
        ):
            kept.extend(g)
            continue
        prior = {n['midi'] for n in groups[ticks[i - 1]]}
        current = {n['midi'] for n in g}
        if len(current & prior) < 2:
            kept.extend(g)
            continue
        hits = {
            m
            for start, m, end in order[
                bisect_left(starts, t - 0.05) : bisect_left(starts, t + 0.05)
            ]
            if end - start > 0.05
        }
        prob = gaps[w].max(0)
        while len(g) > 2:
            n = g[0]
            m = n['midi']
            if (
                (m in hits and prob[m - 21] >= 0.75)
                or m not in prior
                or m + 12 not in current
                or n.get('phaseReset')
                or set(n['techniques']) - {'letRing'}
                or n['string'] < 5
                or (n.get('gain', 1.0) >= 2 and n.get('rise', 0) > 0.3 and n.get('onset', 0) > 0.65)
            ):
                break
            g = g[1:]
        kept.extend(g)
    track['notes'] = sorted(kept, key=lambda n: n['start'])


def review_sweeps(track, clock, duration, frames, predictions, strokes, gaps, chords):
    _return_strokes(track, clock, predictions, strokes, gaps)
    indexed = defaultdict(list)
    for n in track['notes']:
        indexed[n['tick']].append(n)
    ticks = sorted(indexed)
    batches = [indexed[t] for t in ticks]
    times = np.array([np.median([n['start'] for n in g]) for g in batches])
    pitchsets = [{n['midi'] for n in g} for g in batches]
    setup = track['setup']
    ordered = sorted(predictions)
    starts = [p[0] for p in ordered]
    # Require the proposed extension in another compatible grip plus
    # evidence of a fresh attack here. Do not shorten any existing notes.
    for i, pitches in enumerate(pitchsets):
        if not 2 <= len(pitches) <= 4:
            continue
        g = batches[i]
        if len(g) != len(pitches) or any(set(n['techniques']) - {'letRing'} for n in g):
            continue
        t = times[i]
        j = round(t * 100)
        w = slice(max(j - 5, 0), j + 6)
        down, up, mute = strokes[w].max(0)
        if max(up, down) <= max(0.3, mute):
            continue
        labels = chords[w].max(0)
        label = int(labels.argmax())
        if labels[label] < 0.25:
            continue
        a, b = times.searchsorted([t - 2, t + 2])
        near = [k for k in range(a, b) if k != i and len(pitches & pitchsets[k]) >= 2]
        if len(near) < 2:
            continue
        peers = Counter(m for k in near for m in pitchsets[k])
        prob = gaps[w].max(0)
        hits = {
            m: (start, end)
            for start, m, end in ordered[
                bisect_left(starts, t - 0.05) : bisect_left(starts, t + 0.05)
            ]
            if end - start >= 0.05
        }
        options = []
        lo, hi = frames[:, 0].searchsorted([t - 0.045, t + 0.045])
        if hi <= lo:
            continue
        for m in range(max(pitches) + 1, min(max(pitches) + 8, 89)):
            if m % 12 not in chord_classes(label) or not peers[m]:
                continue
            if m not in hits and (prob[m - 21] < 0.5 or peers[m] < 2):
                continue
            if any(m in pitchsets[k] and abs(times[k] - t) < 0.12 for k in range(a, b)):
                continue
            k = int(lo + frames[lo:hi, m + 68].argmax())
            ridge = frames[k : k + 7, m - 20]
            if frames[k, m + 68] < 0.25 or np.count_nonzero(ridge > 0.12) < 3:
                continue
            start = hits[m][0] if m in hits else float(frames[k, 0])
            add = {
                'start': start,
                'midi': m,
                'frame': k,
                'level': float(ridge.max()),
                'techniques': [],
                'strength': float(prob[m - 21]),
                'kind': 'strum',
                'tick': ticks[i],
                'ticks': min(n['ticks'] for n in g),
                'upperSweep': True,
            }
            add['end'] = add['ridgeEnd'] = min(
                duration, hits[m][1] if m in hits else release(frames, add)
            )
            for shape, cost in positions(
                tuple(sorted(pitches | {m})), tuple(setup['tuning']), setup['capo']
            ):
                slots = [(6 - s, f) for s, f in enumerate(shape) if f >= 0]
                trial = [
                    dict(n, string=s, fret=f)
                    for (s, f), n in zip(slots, sorted(g, key=lambda n: n['midi']) + [add])
                ]
                diff = sum(
                    n['string'] != r['string']
                    for n, r in zip(sorted(g, key=lambda n: n['midi']), trial)
                )
                options.append((cost + 0.4 * diff - prob[m - 21] - 0.3 * (m in hits), trial))
        for _, trial in sorted(options, key=lambda r: r[0]):
            if apply_run(batches, i, i + 1, {i: trial}, setup, duration):
                if all(
                    (r['end'], r['ticks']) == (n['end'], n['ticks'])
                    for r, n in zip(batches[i], sorted(g, key=lambda n: n['midi']))
                ):
                    break
                batches[i] = g
    track['notes'] = sorted((n for g in batches for n in g), key=lambda n: n['start'])
