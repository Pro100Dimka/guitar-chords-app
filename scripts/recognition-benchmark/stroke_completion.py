"""Infer missing parts of a stroke from repeated voicings, never from a score reference."""

from bisect import bisect_left, bisect_right
from collections import defaultdict

import numpy as np
from notation import written_bars
from phrase_evidence import playable
from score import validate
from string_span import fresh
from stroke_decisions import pulses


def candidates(groups, tune, dead, pr, rows, x):
    families = defaultdict(list)
    context = sorted(
        (min(n['start'] for n in g), len(g))
        for tick, g in groups.items()
        if tick not in dead and g[0].get('rhythmGrip') and not any(n['techniques'] for n in g)
    )
    times = [t for t, _ in context]
    for tick, g in sorted(groups.items()):
        shape = g[0].get('rhythmGrip')
        if (
            not shape
            or len(shape) != 6
            or tick in dead
            or len(g) < 3
            or any(not n.get('arranged') or n['techniques'] for n in g)
        ):
            continue
        grip = [(6 - j, f, tune[j] + f) for j, f in enumerate(shape) if f >= 0]
        if len(grip) < 5:
            continue
        actual = {(n['string'], n['fret'], n['midi']) for n in g}
        if not actual <= set(grip):
            continue
        families[tuple(grip)].append((tick, min(n['start'] for n in g), actual))
    observations = [
        (min(n['start'] for n in g), {n['midi'] for n in g})
        for t, g in groups.items()
        if len(g) >= 3 and t not in dead
    ]
    for grip, events in families.items():
        target = set(grip[:5])
        low = set(grip[:3])
        bass = {m for _, _, m in low}
        chord = {m for _, _, m in target}
        # Compare alternatives only where more than the bass pattern was played.
        # A run of repeated power chords alone cannot justify a major/minor third.
        repeats = [(at, ms) for at, ms in observations if bass < ms]
        for t, start, actual in events:
            if actual != low and not (
                min(m for _, _, m in actual) == grip[0][2] + 12 and grip[2][2] == grip[0][2] + 12
            ):
                continue
            near = context[bisect_left(times, start - 4) : bisect_right(times, start + 4)]
            if len(near) < 5:
                continue
            sparse = sum(size <= 2 for _, size in near) * 4 >= len(near)
            peers = [s for at, s in repeats if abs(at - start) > 1]
            wide = sum(chord <= s for s in peers)
            complete = wide >= 3 and 2 * wide > len(peers)
            if actual != low:
                # Replacing existing notes needs stronger agreement than filling a gap.
                row = rows.get(t)
                if row is None or row.polyphony() >= 2:
                    continue
                support = fresh(x, row.time, [m for _, _, m in grip[:2]])
                if support.max() < 0.25:
                    continue
                if sum(s == actual and abs(at - start) < 2 for _, at, s in events) < 3:
                    continue
                if len(actual) >= 4 and complete and 4 * wide >= 3 * len(peers) and not sparse:
                    chosen = target
                elif (
                    len(actual) == 3
                    and max(m for _, _, m in actual) == grip[0][2] + 24
                    and sum(bass == ms for _, ms in observations) >= 3
                ):
                    chosen = low
                else:
                    continue
                yield t, [item for item in grip if item in chosen - actual], actual - chosen
                continue
            if not complete or sparse:
                continue
            heard = set(pr[abs(pr[:, 0] - start) < 0.055, 1])
            if not any(m in heard for _, _, m in target - actual):
                continue
            yield t, [item for item in grip[:5] if item not in actual], set()


def review(score, index, predictions, x, gaps, strums):
    tr = score['tracks'][index]
    if (
        not score.get('clock')
        or not len(predictions)
        or score['clock']['pulseTicks'] < 4
        or score['clock']['pulseTicks'] % 4
    ):
        return 0
    capo = tr['setup']['capo']
    tune = [f + capo for f in tr['setup']['tuning']]
    groups = defaultdict(list)
    reserved = defaultdict(list)
    for n in tr['notes']:
        groups[n['tick']].append(n)
        reserved[n['string']].append(n)
    occupied = {
        (n['tick'], n['midi'])
        for j, other in enumerate(score['tracks'])
        if j != index
        for n in other['notes']
    }
    changes = 0
    clock = score['clock']
    rows = {
        r.tick: r
        for bar in clock['bars']
        for r in pulses(bar, clock['pulseTicks'] // 4, gaps, strums)
    }
    # Collect before editing: inferred notes must not vote for further additions.
    for tick, missing, removed in list(
        candidates(groups, tune, set(tr.get('deadStrokes', ())), np.asarray(predictions), rows, x)
    ):
        g = groups[tick]
        added = []
        for s, f, m in missing:
            n = dict(g[0], string=s, fret=f, midi=m)
            for key in ('id', 'positions', 'pitch'):
                n.pop(key, None)
            if (
                (tick, m) in occupied
                or f > 24 - capo
                or any(
                    (u['start'] < n['end'] and u['end'] > n['start'])
                    or (u['tick'] < n['tick'] + n['ticks'] and u['tick'] + u['ticks'] > n['tick'])
                    for u in reserved[s]
                )
            ):
                break
            added.append(n)
        if not added:
            continue
        new = [n for n in g if (n['string'], n['fret'], n['midi']) not in removed] + added
        if len(added) != len(missing) or not playable(groups, g, new, added):
            continue
        groups[tick] = sorted(new, key=lambda n: n['start'])
        for n in added:
            reserved[n['string']].append(n)
        changes += len(added)
    if changes:
        tr['notes'] = [n for t in sorted(groups) for n in groups[t]]
        tr['bars'] = written_bars(tr['notes'], score['clock']['bars'])
        validate(score)
    return changes
