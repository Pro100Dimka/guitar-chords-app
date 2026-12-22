"""Recover missed attacks in an established distorted strumming pulse."""

from collections import Counter, defaultdict

import numpy as np
from fretboard import hand
from notation import written_bars
from score import validate
from string_span import fresh
from stroke_decisions import pulses
from weak_strums import impact


def pitches(g):
    return tuple(sorted(n['midi'] for n in g))


def proposals(bars, groups, step, x, pr):
    rows = [r for bar in bars for r in bar]
    by_tick = {r.tick: r for r in rows}
    # A hole in an eighth-note run needs a repeated voicing and a new bass attack.
    for r in rows:
        t = r.tick
        if t in groups or t - step in groups or t + step in groups:
            continue
        context = [groups.get(t + step * d, []) for d in (-8, -6, -4, -2, 2, 4, 6, 8)]
        chords = [g for g in context if len(g) >= 3]
        if len(chords) < 5:
            continue
        grip, count = Counter(pitches(g) for g in chords).most_common(1)[0]
        if count < 3 or count * 2 < len(chords):
            continue
        fits = [g for g in chords if pitches(g) == grip and any(n.get('arranged') for n in g)]
        if not fits:
            continue
        source = min(fits, key=lambda g: abs(g[0]['tick'] - t))
        if abs(source[0]['tick'] - t) > step * 2:
            continue
        heard = set(pr[abs(pr[:, 0] - r.time) < 0.055, 1])
        if grip[0] not in heard or impact(x, r.time) < 1.15:
            continue
        if len(heard - set(grip)) > len(heard.intersection(grip)):
            continue
        yield r, source, step * 2
    # For faster strokes also demand the same phase in neighbouring measures.
    for j, bar in enumerate(bars):
        for h, r in enumerate(bar):
            t = r.tick
            if t in groups:
                continue
            left = groups.get(t - step, [])
            if len(left) < 4 or pitches(left) != pitches(groups.get(t + step, [])):
                continue
            if not any(n.get('arranged') for n in left):
                continue
            if sum(len(groups.get(t + step * d, ())) >= 3 for d in range(-4, 5)) < 6:
                continue
            if not groups.get(t - 2 * step):
                continue
            peers = [
                other[h]
                for k, other in enumerate(bars)
                if len(other) == len(bar) and 0 < abs(k - j) <= 6
            ]
            if sum(len(groups.get(u.tick, ())) >= 3 for u in peers) < 2:
                continue
            if impact(x, r.time) < 1.05:
                continue
            yield r, left, step
    for bar in bars:
        # Pickup before a bass change: require fresh partials on most strings.
        if len(bar) < 8:
            continue
        r = bar[-1]
        t = r.tick
        if t in groups or t + step not in by_tick:
            continue
        before = groups.get(t - step, [])
        after = groups.get(t + step, [])
        if min(len(before), len(after)) < 3 or not any(n.get('arranged') for n in before):
            continue
        notes = pitches(before)
        if notes[0] == min(pitches(after)):
            continue
        downbeats = [groups.get(z.tick, []) for z in bar[::2]]
        if sum(len(g) >= 2 for g in downbeats) < len(downbeats) - 1:
            continue
        if sum(bool(g) and min(pitches(g)) == notes[0] for g in downbeats) < len(downbeats) * 0.75:
            continue
        rise = fresh(x, r.time, notes)
        if np.count_nonzero(rise > 0.25) * 3 < 2 * len(notes):
            continue
        if impact(x, r.time) < 1.05:
            continue
        yield r, before, step


def review(score, index, stereo, gaps, strums, predictions):
    clock = score.get('clock')
    if not clock or clock['pulseTicks'] < 4 or clock['pulseTicks'] % 4 or not len(predictions):
        return 0
    step = clock['pulseTicks'] // 4
    bars = [list(pulses(b, step, gaps, strums)) for b in clock['bars']]
    tr = score['tracks'][index]
    groups = defaultdict(list)
    for n in tr['notes']:
        groups[n['tick']].append(n)
    occupied = {
        (n['tick'], n['midi'])
        for j, other in enumerate(score['tracks'])
        if j != index
        for n in other['notes']
    }
    boundaries = {r.tick: r.time for bar in bars for r in bar}
    count = 0
    dead = set(tr.get('deadStrokes', ()))
    for r, source, span in list(
        proposals(bars, groups, step, stereo.mean(1), np.asarray(predictions))
    ):
        t = r.tick
        if any(t - span < u < t + span for u in groups) or any(
            t - span <= u <= t + span for u in dead
        ):
            continue
        if t + span not in boundaries or len({n['string'] for n in source}) != len(source):
            continue
        grip = tuple(
            next((n['fret'] for n in source if n['string'] == s), -1) for s in range(6, 0, -1)
        )
        if not hand(grip):
            continue
        if any(n['techniques'] or (t, n['midi']) in occupied for n in source):
            continue
        if any(
            n['techniques'] for g in (groups.get(t - span, ()), groups.get(t + span, ())) for n in g
        ):
            continue
        old = [
            n
            for u, g in groups.items()
            if u < t
            for n in g
            if n['tick'] + n['ticks'] > t or n['end'] > r.time
        ]
        if any(
            n['tick'] != t - span
            or n['start'] >= r.time
            or (
                not n.get('arranged')
                and not any((n['string'], n['midi']) == (u['string'], u['midi']) for u in source)
            )
            for n in old
        ):
            continue
        end = min(
            [score['duration'], r.time + 0.4, boundaries[t + span]]
            + [n['start'] for u, g in groups.items() if u > t for n in g]
        )
        if end <= r.time or any(n['physicalSeconds'] <= 0 for n in source):
            continue
        for n in old:
            n['end'] = min(n['end'], r.time)
            n['ticks'] = min(n['ticks'], span)
            n['physicalSeconds'] = n['end'] - n['start']
        for n in source:
            stop = min(end, r.time + n['physicalSeconds'])
            new = dict(
                n,
                tick=t,
                ticks=span,
                start=r.time,
                end=stop,
                physicalSeconds=stop - r.time,
                arranged=True,
            )
            for field in ('id', 'frame', 'ridgeEnd', 'onset', 'gain', 'rise', 'level', 'positions'):
                new.pop(field, None)
            groups[t].append(new)
        count += 1
    if count:
        tr['notes'] = [n for t in sorted(groups) for n in groups[t]]
        tr['bars'] = written_bars(tr['notes'], clock['bars'])
        validate(score)
    return count
