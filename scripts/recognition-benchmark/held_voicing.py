"""Decode held chord shapes separately from the contacted strings."""

from itertools import groupby, pairwise

import numpy as np
from notation import written_bars
from rhythm_edition import shapes
from score import validate


def decode(gs, options):
    # Last state leaves unmodelled playing (including single-note lines) alone.
    sets = [{m for s, f, m in opt} for opt in options]
    cost = np.zeros(len(sets) + 1)
    prev = []
    for g in gs:
        a = {n['midi'] for n in g}
        scores = [2 * len(a & b) - 3 * len(a - b) - 0.35 * len(b - a) - 2 for b in sets] + [0]
        best = int(cost.argmax())
        stay = cost >= cost[best] - 3
        prev.append(np.where(stay, np.arange(len(cost)), best))
        cost = np.maximum(cost, cost[best] - 3) + scores
    state = int(cost.argmax())
    path = []
    for link in reversed(prev):
        path.append(state)
        state = int(link[state])
    return path[::-1]


def review(v, index, x):
    tr = v['tracks'][index]
    gs = [list(g) for _, g in groupby(tr['notes'], key=lambda n: n['tick'])]
    tune = [t + tr['setup']['capo'] for t in tr['setup']['tuning']]
    if not gs or not v.get('clock') or not np.any(x) or list(np.diff(tune)) != [5, 5, 5, 4, 5]:
        return 0
    options = [
        [(6 - s, f, tune[s] + f) for s, f in enumerate(shape) if f >= 0]
        for shape in shapes().values()
        if max(shape) + tr['setup']['capo'] <= 24
    ]
    # Never use previously synthesised chords as independent evidence.
    from drive_strums import evidence

    strengths, _ = evidence(x, [min(n['start'] for n in g) for g in gs], [])
    path = []
    for g in gs:
        if any(n.get('arranged') or set(n['techniques']) - {'letRing'} for n in g):
            path.append(len(options))
            continue
        path.append(None)
    boundaries = np.cumsum(
        [0] + [int(b[0]['tick'] - a[0]['tick'] > v['ppq']) for a, b in pairwise(gs)]
    )
    for (_, eligible), it in groupby(
        range(len(gs)), key=lambda j: (boundaries[j], path[j] is None)
    ):
        if not eligible:
            continue
        ids = list(it)
        for j, state in zip(ids, decode([gs[k] for k in ids], options), strict=True):
            path[j] = state
    # The same state may continue across a barline. Count each attack once.
    count = 0
    for (_, state), it in groupby(range(len(gs)), key=lambda i: (boundaries[i], path[i])):
        ids = list(it)
        if state == len(options) or len(ids) < 4:
            continue
        shape = options[state]
        ms = {m for s, f, m in shape}
        anchors = [j for j in ids if len(gs[j]) >= 3]
        if len(anchors) < max(3, len(ids) * 0.5):
            continue
        seen = {m: sum(any(n['midi'] == m for n in gs[j]) for j in anchors) for m in ms}
        if sum(len(gs[j]) >= 4 for j in anchors) < len(anchors) * 0.5:
            continue
        for j in ids:
            g = gs[j]
            if strengths[j] < 0.5 or len(g) < 2:
                continue
            a = {n['midi'] for n in g}
            if len(a) != len(g) or not a < ms:
                continue
            chosen = [
                (s, f, m)
                for s, f, m in shape
                if m in a
                or (min(a) < m < max(a) and seen[m] >= 2)
                or seen[m] >= len(anchors) * 0.65
                or (len(a) >= len(shape) - 1 and seen[m] >= 1)
            ]
            if len(chosen) <= len(g) or not all(
                (n['string'], n['fret'], n['midi']) in chosen for n in g
            ):
                continue
            tick = g[0]['tick']
            start = min(n['start'] for n in g)
            busy = [
                n
                for k in range(j)
                for n in gs[k]
                if n['tick'] + n['ticks'] > tick or n['end'] > start
            ]
            if any(
                (n['string'], n['fret'], n['midi']) not in shape or n['start'] >= start
                for n in busy
            ):
                continue
            stop = min(n['end'] for n in g)
            ticks = min(n['ticks'] for n in g)
            if j + 1 < len(gs):
                stop = min(stop, min(n['start'] for n in gs[j + 1]))
                ticks = min(ticks, gs[j + 1][0]['tick'] - tick)
            if stop <= start:
                continue
            if any(n['start'] < stop for n in (gs[j + 2] if j + 2 < len(gs) else [])):
                continue
            for n in busy:
                if any(s == n['string'] and m not in a for s, f, m in chosen):
                    n['ticks'] = min(n['ticks'], tick - n['tick'])
                    n['end'] = min(n['end'], start)
                    n['physicalSeconds'] = n['end'] - n['start']
            g.extend(
                [
                    {
                        'string': s,
                        'fret': f,
                        'midi': m,
                        'tick': tick,
                        'ticks': ticks,
                        'start': start,
                        'end': stop,
                        'kind': 'simultaneous',
                        'techniques': [],
                        'strength': 0.65,
                        'physicalSeconds': stop - start,
                    }
                    for s, f, m in chosen
                    if m not in a
                ]
            )
            count += 1
    if count:
        tr['notes'] = [n for g in gs for n in g]
        tr['bars'] = written_bars(tr['notes'], v['clock']['bars'])
        validate(v)
    return count
