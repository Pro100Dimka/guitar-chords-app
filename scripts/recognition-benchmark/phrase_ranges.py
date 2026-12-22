"""Estimate strummed string ranges from recurring playable grips and local timbre."""

from collections import Counter
from itertools import groupby

import numpy as np
from drive_strums import evidence
from muted_strokes import features
from notation import written_bars
from score import validate


def pick(group, peers, setup, compressed, distorted):
    pitches = {n['midi'] for n in group}
    grip = group[0].get('rhythmGrip')
    freq = Counter(m for g in peers for m in {n['midi'] for n in g})
    if grip:
        shape = [
            (6 - i, f, setup['tuning'][i] + setup['capo'] + f) for i, f in enumerate(grip) if f >= 0
        ]
        root = shape[0][2]
        fifth = next((s for s in shape if s[2] == root + 7), None)
        if (
            compressed
            and fifth
            and (root in pitches or root + 7 in pitches)
            and freq[root + 7] * 3 >= len(peers)
        ):
            return [shape[0], fifth]
        if compressed:
            return None
        if distorted and [m - root for s, f, m in shape[:3]] == [0, 7, 12]:
            if (
                freq[root] * 3 >= len(peers)
                and freq[root + 7] * 3 >= len(peers)
                and {root, root + 7, root + 12} & pitches
            ):
                return shape[:3]
            return None
        if (
            len(shape) >= 3
            and [m - root for _, _, m in shape[:3]] == [0, 7, 12]
            and (root in pitches or root + 7 in pitches)
        ):
            stable = [s for s in shape if freq[s[2]] * 2 >= len(peers)]
            if all(freq[m] * 3 >= len(peers) for s, f, m in shape[:3]):
                return [s for s in shape if s in stable or s[2] in pitches]
    # Use an observed fingering with support across independent strokes.
    options = []
    for g in peers:
        mids = {n['midi'] for n in g}
        if len(mids) < 3 or len(mids & pitches) < 2:
            continue
        if len(pitches - mids) > 1:
            continue
        stable = [n for n in g if 3 * freq[n['midi']] >= len(peers)]
        if len(stable) < 3:
            continue
        value = sum(freq[n['midi']] for n in stable)
        options.append((value, [(n['string'], n['fret'], n['midi']) for n in stable]))
    if options:
        best = max(options, key=lambda x: x[0])[1]
        if len(best) > len(group) and pitches.issubset({m for s, f, m in best}):
            return best
    return None


def revise(score, index, audio):
    tr = score['tracks'][index]
    bars = score['clock']['bars']
    starts = [b['tick'] for b in bars]
    groups = [list(g) for _, g in groupby(tr['notes'], key=lambda n: n['tick'])]
    if not groups or not bars or not np.any(audio):
        return 0
    times = [min(n['start'] for n in g) for g in groups]
    specs = features(audio, times)
    levels = np.median(specs, axis=0)
    proposed = {}
    prior_end = 0
    prior_tick = 0
    for _, it in groupby(
        range(len(groups)), key=lambda i: np.searchsorted(starts, groups[i][0]['tick'], 'right')
    ):
        ids = list(it)
        if len(ids) < 4 or sum(len(groups[i]) >= 2 for i in ids) * 2 < len(ids):
            continue
        tone = np.median(specs[ids], axis=0)
        distorted = tone[3] > -16 and tone[0] < -3
        compressed = (
            distorted and tone[4] > levels[4] and np.median(np.diff(np.array(times)[ids])) < 0.18
        )
        for i in ids:
            g = groups[i]
            if any(n.get('techniques') for n in g):
                continue
            if len(g) < 2 or any(n['kind'] not in ('strum', 'simultaneous') for n in g):
                continue
            peers = [
                groups[k]
                for k in ids
                if abs(k - i) <= 5
                and abs(times[k] - times[i]) <= 1.5
                and len(groups[k]) >= 2
                and not groups[k][0].get('techniques')
            ]
            if len(peers) < 4:
                continue
            shape = pick(g, peers, tr['setup'], compressed, distorted)
            if not shape or sorted(m for s, f, m in shape) == sorted(n['midi'] for n in g):
                continue
            proposed[i] = shape
    for i, shape in recurring(groups, bars).items():
        proposed.setdefault(i, shape)
    remove = simplify_picking(groups, bars)
    count = len(remove)
    notes = []
    for i, g in enumerate(groups):
        tick = g[0]['tick']
        stop = max(n['end'] for n in g)
        written = max(n['ticks'] for n in g)
        if (
            i in proposed
            and prior_end <= times[i]
            and prior_tick <= tick
            and (
                i + 1 == len(groups)
                or (stop <= times[i + 1] and tick + written <= groups[i + 1][0]['tick'])
            )
        ):
            rows = []
            for s, f, m in proposed[i]:
                old = next((n for n in g if n['midi'] == m), None)
                if old is not None:
                    rows.append(dict(old, string=s, fret=f))
                else:
                    n = min(g, key=lambda n: n['start'])
                    rows.append(dict(n, string=s, fret=f, midi=m))
            g = rows
            count += 1
        notes.extend(n for n in g if id(n) not in remove)
        prior_end = max(prior_end, stop)
        prior_tick = max(prior_tick, tick + written)
    if count:
        tr['notes'] = notes
        tr['bars'] = written_bars(notes, bars)
        validate(score)
    return count


def recurring(groups, bars):
    starts = np.array([bar['tick'] for bar in bars])
    bybar = [{} for b in bars]
    for i, g in enumerate(groups):
        tick = g[0]['tick']
        j = int(starts.searchsorted(tick, 'right')) - 1
        bybar[j][tick - starts[j]] = i
    pitches = [{n['midi'] for n in g} for g in groups]
    known = [{(off, m) for off, k in row.items() for m in pitches[k]} for row in bybar]
    result = {}
    for j, row in enumerate(bybar):
        if sum(len(pitches[k]) >= 2 for k in row.values()) < 4:
            continue
        for off, k in row.items():
            if any(n['techniques'] for n in groups[k]):
                continue
            peers = []
            for l, r in enumerate(bybar):
                if j == l or bars[j]['ticks'] != bars[l]['ticks'] or off not in r:
                    continue
                q = r[off]
                if not pitches[k] & pitches[q] or any(n['techniques'] for n in groups[q]):
                    continue
                same = len(known[j] & known[l]) - len(pitches[k] & pitches[q])
                if same >= 0.5 * (len(known[j] | known[l]) - len(pitches[k] | pitches[q])):
                    peers.append(q)
            if len(peers) < 2:
                continue
            counts = Counter(m for q in peers for m in pitches[q])
            supported = {m for m, f in counts.items() if 3 * f >= 2 * len(peers)}
            if len(supported) < 2 or not pitches[k] < supported:
                continue
            source = next((q for q in peers if pitches[q] == supported), None)
            if source is not None:
                result[k] = [(n['string'], n['fret'], n['midi']) for n in groups[source]]
    return result


def simplify_picking(groups, bars):
    starts = np.array([b['tick'] for b in bars])
    rows = [{} for _ in bars]
    for g in groups:
        j = starts.searchsorted(g[0]['tick'], 'right') - 1
        rows[j][g[0]['tick'] - starts[j]] = g
    notes = [{(t, n['midi']) for t, g in row.items() for n in g} for row in rows]
    remove = set()
    for j, row in enumerate(rows):
        if len(row) < 6 or sum(len(g) == 1 for g in row.values()) < len(row) * 0.65:
            continue
        neighbors = [
            k
            for k, x in enumerate(notes)
            if j != k
            and bars[k]['ticks'] == bars[j]['ticks']
            and len(x & notes[j]) >= 0.5 * len(x | notes[j])
        ]
        if len(neighbors) < 2:
            continue
        for t, g in row.items():
            if len(g) != 2 or any(n['techniques'] for n in g):
                continue
            hits = [rows[k][t] for k in neighbors if t in rows[k]]
            if len(hits) < 2:
                continue
            for n in g:
                if sum(len(h) == 1 and h[0]['midi'] == n['midi'] for h in hits) >= 0.8 * len(hits):
                    other = next(m for m in g if m is not n)
                    if not any(a['midi'] == other['midi'] for h in hits for a in h):
                        remove.add(id(other))
    return remove


def fill_strokes(score, index, audio):
    tr = score['tracks'][index]
    bars = score['clock']['bars']
    step = score['clock']['pulseTicks'] // 4
    groups = {tick: list(g) for tick, g in groupby(tr['notes'], key=lambda n: n['tick'])}
    times = []
    rows = []
    for bar in bars:
        row = {}
        for beat, (a, b) in enumerate(zip(bar['beats'], bar['beats'][1:])):
            for k in range(4):
                off = (beat * 4 + k) * step
                row[off] = len(times)
                times.append(a + (b - a) * k / 4)
        rows.append(row)
    if not times or not np.any(audio):
        return 0
    strength, _ = evidence(audio, times, [])
    shapes = [
        {
            off: {n['midi'] for n in groups[bar['tick'] + off]}
            for off in row
            if bar['tick'] + off in groups
        }
        for row, bar in zip(rows, bars)
    ]
    sets = [{(off, m) for off, pitches in row.items() for m in pitches} for row in shapes]
    add = []
    onsets = np.array(sorted(groups))
    for j, row in enumerate(shapes):
        if len(row) < 4:
            continue
        peers = [
            k
            for k, z in enumerate(sets)
            if j != k
            and bars[k]['ticks'] == bars[j]['ticks']
            and len(z & sets[j]) >= 0.45 * len(z | sets[j])
        ]
        if len(peers) < 2:
            continue
        for off, q in rows[j].items():
            t = bars[j]['tick'] + off
            if off in row or t in tr.get('deadStrokes', []) or strength[q] < 0.3:
                continue
            support = [k for k in peers if off in shapes[k]]
            if len(support) * 3 < 2 * len(peers):
                continue
            votes = Counter(m for k in support for m in shapes[k][off])
            target = {m for m, c in votes.items() if c * 3 >= 2 * len(support)}
            if not target:
                continue
            pos = int(np.searchsorted(onsets, t))
            if not 0 < pos < len(onsets):
                continue
            left, right = groups[onsets[pos - 1]], groups[onsets[pos]]
            if (
                t - onsets[pos - 1] < step
                or onsets[pos] - t < step
                or onsets[pos] - onsets[pos - 1] > 4 * step
            ):
                continue
            if any(n.get('techniques') for n in left + right):
                continue
            start = times[q]
            end = min(n['start'] for n in right)
            if not max(n['start'] for n in left) < start < end:
                continue
            if any(
                n['tick'] < onsets[pos - 1] and (n['tick'] + n['ticks'] > t or n['end'] > start)
                for n in tr['notes']
            ):
                continue
            src = next(
                (groups[bars[k]['tick'] + off] for k in support if shapes[k][off] == target), None
            )
            if not src or any(n['techniques'] for n in src):
                continue
            if add and add[-1]['tick'] >= onsets[pos - 1]:
                continue
            for n in left:
                n['end'] = min(n['end'], start)
                n['ticks'] = int(min(n['ticks'], t - n['tick']))
                n['physicalSeconds'] = n['end'] - n['start']
            end = min(end, start + 0.4)
            for n in src:
                add.append(
                    {
                        'start': start,
                        'end': end,
                        'physicalSeconds': end - start,
                        'tick': t,
                        'ticks': int(min(n['ticks'], onsets[pos] - t)),
                        'string': n['string'],
                        'midi': n['midi'],
                        'fret': n['fret'],
                        'techniques': [],
                        'strength': n.get('strength', 0.5),
                        'kind': n['kind'],
                    }
                )
    if add:
        tr['notes'] = sorted(tr['notes'] + add, key=lambda n: n['tick'])
        tr['bars'] = written_bars(tr['notes'], bars)
        validate(score)
    return len(add)


def review(score, index, audio):
    if not score.get('clock'):
        return 0, 0
    return revise(score, index, audio), fill_strokes(score, index, audio)
