"""Review the recurring chord across a dense passage, preserving sparse picking."""

from collections import Counter
from itertools import groupby

import numpy as np
from fretboard import RATE, hand
from muted_strokes import features
from notation import written_bars
from score import validate


def consensus(row):
    # Look for a recurring grip, even where some of its attacks lost strings.
    clean = [g for g in row if not any(n['techniques'] for n in g)]
    if len(clean) < 5 or sum(len(g) > 1 for g in clean) < 0.6 * len(clean):
        return None
    counts = Counter(n['midi'] for g in clean for n in g)
    # A recurrent two-string pattern can coexist with occasional full strokes.
    shapes = Counter(tuple(sorted((n['string'], n['fret'], n['midi']) for n in g)) for g in clean)
    single, votes = shapes.most_common(1)[0]
    if len(single) == 2 and votes * 2 >= len(clean):
        return single
    candidates = []
    for g in clean:
        shape = sorted((n['string'], n['fret'], n['midi']) for n in g)
        if len(shape) < 4:
            continue
        if any(counts[m] < 0.25 * len(clean) for s, f, m in shape):
            continue
        positions = {s: f for s, f, m in shape}
        if not hand(tuple(positions.get(s, -1) for s in range(6, 0, -1))):
            continue
        value = sum(counts[m] for s, f, m in shape)
        candidates.append((value, shape))
    if not candidates:
        return None
    grip = max(candidates, key=lambda pair: pair[0])[1]
    notes = {m for s, f, m in grip}
    explained = sum(len(notes & {n['midi'] for n in g}) for g in clean)
    if explained < 0.72 * sum(map(len, clean)):
        return None
    return grip


def inaudible(audio, groups):
    # A normalized pitch probability can remain high in digital silence.
    # Reject only an entire attack whose surrounding signal is below -60 dB
    # relative to typical loud passages in the same stem.
    width = RATE // 10
    if len(audio) < width:
        return set()
    level = np.percentile(
        np.std(audio[: len(audio) // width * width].reshape(-1, width), axis=1), 90
    )
    if not level:
        return set()
    skip = set()
    for j, g in enumerate(groups):
        a = max(0, round(min(n['start'] for n in g) * RATE) - width // 2)
        b = min(len(audio), round(max(n['start'] for n in g) * RATE) + width)
        if b > a and np.std(audio[a:b]) < level * 0.001:
            skip.add(j)
    return skip


def extend(score, index, audio):
    tr = score['tracks'][index]
    bars = score['clock']['bars']
    starts = np.array([b['tick'] for b in bars])
    groups = [list(g) for _, g in groupby(tr['notes'], key=lambda n: n['tick'])]
    skip = inaudible(audio, groups)
    proposals = {}
    spec = features(audio, [g[0]['start'] for g in groups])
    if not groups or not np.any(audio):
        return 0
    for _, sequence in groupby(
        range(len(groups)), key=lambda j: starts.searchsorted(groups[j][0]['tick'], 'right')
    ):
        ids = list(sequence)
        if len(ids) < 5:
            continue
        shape = consensus([groups[j] for j in ids])
        tone = np.median(spec[ids], axis=0)
        grips = Counter(
            tuple(groups[k][0]['rhythmGrip']) for k in ids if groups[k][0].get('rhythmGrip')
        )
        consistent_grip = False
        if grips:
            grip, c = grips.most_common(1)[0]
            setup = tr['setup']
            full = [
                (6 - k, f, setup['tuning'][k] + setup['capo'] + f)
                for k, f in enumerate(grip)
                if f >= 0
            ]
            if not full:
                continue
            root = full[0][2]
            fifth = next((z for z in full if z[2] == root + 7), None)
            fifths = [
                g for g in (groups[k] for k in ids) if {root, root + 7} <= {n['midi'] for n in g}
            ]
            if c >= 0.8 * len(ids) and fifth:
                if (
                    len(fifths) * 4 >= len(ids)
                    and tone[3] > -17
                    and tone[0] < -3
                    and np.median(np.diff([groups[k][0]['start'] for k in ids])) < 0.18
                ):
                    shape = [full[0], fifth]
                    consistent_grip = True
                elif (
                    tone[0] < -3
                    and tone[3] > -17
                    and len(full) >= 3
                    and full[2][2] == root + 12
                    and any(n['midi'] == root + 12 for k in ids for n in groups[k])
                ):
                    shape = full[:3]
                    consistent_grip = True
                elif (
                    tone[0] > 0
                    and tone[3] < -17
                    and sum(len(groups[k]) >= 4 for k in ids) * 2 >= len(ids)
                ):
                    shape = full
                    consistent_grip = True
        if not shape:
            continue
        if not consistent_grip and len(shape) > 2 and (tone[3] > -17 or tone[0] < 0):
            continue
        if not consistent_grip and len(shape) == 2 and tone[3] < -18:
            continue
        pitches = {m for s, f, m in shape}
        for j in ids:
            g = groups[j]
            if any(n['techniques'] for n in g):
                continue
            if consistent_grip and tuple(g[0].get('rhythmGrip', ())) != grip:
                continue
            found = {n['midi'] for n in g}
            common = pitches & found
            if (
                found == pitches
                or not common
                and not (
                    consistent_grip
                    and len(shape) == 2
                    and any((m - shape[0][2]) % 12 in (0, 7) for m in found)
                )
            ):
                continue
            if len(shape) == 2:
                if (
                    not consistent_grip
                    and sum({n['midi'] for n in groups[k]} == pitches for k in ids) < len(ids) * 0.5
                ):
                    continue
            elif consistent_grip and len(shape) == 3:
                if len(common) < 1 or len(found) < 2:
                    continue
            elif len(common) < 2 or len(found - pitches) > 0:
                continue
            if len(shape) < len(g) and len(shape) > 2:
                continue
            if (
                not consistent_grip
                and len(shape) > 2
                and not any(
                    len(groups[k]) >= len(shape) - 1 for k in ids if k != j and abs(k - j) <= 2
                )
            ):
                continue
            proposals[j] = shape
    output = []
    count = len(skip)
    for j, g in enumerate(groups):
        if j in skip:
            continue
        if j in proposals:
            shape = proposals[j]
            start = min(n['start'] for n in g)
            tick = g[0]['tick']
            end = min(n['end'] for n in g)
            stop = min(n['ticks'] for n in g)
            if j + 1 < len(groups):
                end = min(end, min(n['start'] for n in groups[j + 1]))
                stop = min(stop, groups[j + 1][0]['tick'] - tick)
            busy = [n for n in output if n['end'] > start or n['tick'] + n['ticks'] > tick]
            existing = {n['string']: n['fret'] for n in busy}
            active = {s: f for s, f, m in shape}
            valid = not (existing.keys() & active.keys()) and hand(
                tuple((existing | active).get(s, -1) for s in range(6, 0, -1))
            )
            if valid and stop > 0 and end > start:
                original = {(n['string'], n['midi']): n for n in g}
                g = [
                    original.get(
                        (s, m),
                        {
                            'string': s,
                            'fret': f,
                            'midi': m,
                            'start': start,
                            'end': end,
                            'physicalSeconds': end - start,
                            'tick': tick,
                            'ticks': stop,
                            'kind': 'simultaneous',
                            'strength': 0.65,
                            'techniques': [],
                        },
                    )
                    for s, f, m in shape
                ]
                count += 1
        output.extend(g)
    if count:
        tr['notes'] = output
        tr['bars'] = written_bars(output, bars)
        validate(score)
    return count
