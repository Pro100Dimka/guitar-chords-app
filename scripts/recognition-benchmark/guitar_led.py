"""Review guitar-led bars without requiring a loud rhythm section."""

from collections import Counter, defaultdict

import numpy as np
from fretboard import hand
from notation import written_bars
from phrase_evidence import playable
from score import validate
from stroke_decisions import pulses


def shape(g):
    return tuple(sorted((n['string'], n['fret'], n['midi']) for n in g))


def candidates(bar, groups, dead, pr):
    hits = [r for r in bar if r.sweep > 0.35 and r.polyphony() >= 3]
    if len(hits) < 4:
        return
    samples = Counter(
        shape(groups[r.tick])
        for r in hits
        if r.tick in groups and len(groups[r.tick]) >= 4 and r.tick not in dead
    )
    if not samples:
        return
    grip, count = samples.most_common(1)[0]
    if count < 3 or count * 2 <= samples.total():
        return
    if not hand(tuple(next((f for s, f, m in grip if s == j), -1) for j in range(6, 0, -1))):
        return
    target = {m for s, f, m in grip}
    if (
        len(target) != len(grip)
        or len({s for s, _, _ in grip}) != len(grip)
        or min(target) < 21
        or max(target) > 108
    ):
        return
    step = bar[1].tick - bar[0].tick
    for r in hits:
        if r.tick in dead:
            continue
        actual = groups.get(r.tick, [])
        # A brush leading into a complete stroke need not be another full sweep.
        if actual and not groups.get(r.tick - step) and shape(groups.get(r.tick + step, ())) == grip:
            continue
        if len(actual) >= len(grip):
            continue
        if actual and not {n['midi'] for n in actual} <= target:
            continue
        heard = set(pr[abs(pr[:, 0] - r.time) < 0.055, 1])
        struck = {m for m in target if r.pitches[m - 21] > 0.25}
        if len(struck) < 3 or len(heard & target) < 2:
            continue
        if not actual and len(struck & heard) < 3:
            continue
        yield r, grip


def light_strokes(bar, groups, dead, pr, step):
    # The strum detector also fires on picked strings. In sparse bars, require
    # the same pitch from both onset models and reuse a nearby fingering.
    for r in bar:
        t = r.tick
        if t in groups or t in dead or r.sweep < 0.3:
            continue
        if not groups.get(t - 2 * step) or not groups.get(t + 2 * step):
            continue
        # Don't interpolate single picked notes across a transition to chords.
        if any(len(groups.get(t + d * step, ())) > 1 for d in (-4, -2, 2, 4)):
            continue
        if any(t - 2 * step < u < t + 2 * step for u in groups):
            continue
        heard = {
            int(m)
            for m in pr[abs(pr[:, 0] - r.time) < 0.055, 1]
            if 21 <= m < 109 and r.pitches[int(m) - 21] > 0.3
        }
        if len(heard) != 1:
            continue
        for u in (t - 2 * step, t + 2 * step, t - 4 * step, t + 4 * step):
            match = next(
                (
                    n
                    for n in groups.get(u, ())
                    if n['midi'] in heard and not set(n['techniques']) - {'letRing'}
                ),
                None,
            )
            if match:
                yield r, shape([match])
                break


def review(score, index, selected, gaps, strums, predictions):
    clock = score['clock']
    tr = score['tracks'][index]
    if not clock or clock['pulseTicks'] < 4 or clock['pulseTicks'] % 4 or not len(predictions):
        return 0
    step = clock['pulseTicks'] // 4
    groups = defaultdict(list)
    for n in tr['notes']:
        groups[n['tick']].append(n)
    occupied = {
        (n['tick'], n['midi'])
        for j, other in enumerate(score['tracks'])
        if j != index
        for n in other['notes']
    }
    dead = set(tr.get('deadStrokes', ()))
    pr = np.asarray(predictions)
    edits = []
    for j in selected:
        bar = list(pulses(clock['bars'][j], step, gaps, strums))
        edits.extend(candidates(bar, groups, dead, pr))
        edits.extend(light_strokes(bar, groups, dead, pr, step))
    count = 0
    # Prefer a verified chord over an isolated pitch at the same position.
    visited = set()
    for r, grip in sorted(edits, key=lambda item: item[0].tick):
        t = r.tick
        if t in visited:
            continue
        g = groups.get(t, [])
        heard = set(pr[abs(pr[:, 0] - r.time) < 0.055, 1])
        start = min((n['start'] for n in g), default=r.time)
        if any(set(n['techniques']) - {'letRing'} for n in g):
            continue
        added = []
        cuts = []
        for s, f, m in grip:
            if m not in heard and r.pitches[m - 21] < 0.25:
                continue
            if (t, m) in occupied or any(n['midi'] == m or n['string'] == s for n in g):
                continue
            held = [
                n
                for u, h in groups.items()
                if u < t
                for n in h
                if n['string'] == s and (u + n['ticks'] > t or n['end'] > start)
            ]
            # Only a fresh attack on the same pitch may end an existing vibration.
            if held and (
                m not in heard
                or r.pitches[m - 21] < 0.3
                or any(
                    n['midi'] != m or n['start'] >= start or set(n['techniques']) - {'letRing'}
                    for n in held
                )
            ):
                continue
            end = min(
                [score['duration'], start + 0.3]
                + [n['start'] for u, h in groups.items() if u > t for n in h]
            )
            if end <= start:
                continue
            ticks = min([step] + [u - t for u in groups if t < u < t + step])
            cuts.extend(held)
            added.append(
                {
                    'tick': t,
                    'ticks': ticks,
                    'start': start,
                    'end': end,
                    'physicalSeconds': end - start,
                    'string': s,
                    'fret': f,
                    'midi': m,
                    'techniques': [],
                    'kind': 'single' if len(grip) == 1 else 'simultaneous',
                    'arranged': True,
                    'strength': float(r.pitches[m - 21]),
                }
            )
        if (
            not added
            or (not g and len(grip) > 1 and len(added) < 3)
            or not playable(groups, g, g + added, added)
        ):
            continue
        for n in cuts:
            n['end'] = min(n['end'], start)
            n['physicalSeconds'] = n['end'] - n['start']
            n['ticks'] = min(n['ticks'], t - n['tick'])
        groups[t] = sorted(g + added, key=lambda n: n['start'])
        visited.add(t)
        count += len(added)
    if count:
        tr['notes'] = [n for t in sorted(groups) for n in groups[t]]
        tr['bars'] = written_bars(tr['notes'], clock['bars'])
        validate(score)
    return count
