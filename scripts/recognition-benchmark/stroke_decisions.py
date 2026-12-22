"""Independent technique, attack and string decisions for desktop guitar tracks."""

from collections import defaultdict
from dataclasses import dataclass

import numpy as np
from drive_strums import transient_curve
from fretboard import hand
from notation import written_bars
from rhythm_edition import shapes
from score import validate


@dataclass(frozen=True)
class Pulse:
    tick: int
    time: float
    pitches: np.ndarray
    sweep: float

    def polyphony(self):
        return np.count_nonzero(self.pitches[14:64] > 0.3)


def pulses(bar, step, gaps, strums):
    # Partition the frame clock. One transient cannot vote for two neighbours.
    for beat, (start, stop) in enumerate(zip(bar['beats'], bar['beats'][1:])):
        for division in range(4):
            t = start + (stop - start) * division / 4
            radius = min(0.055, (stop - start) / 8)
            lo = max(0, int(np.ceil(100 * (t - radius))))
            hi = max(lo, int(np.ceil(100 * (t + radius))))
            yield Pulse(
                bar['tick'] + step * (beat * 4 + division),
                t,
                gaps[lo:hi].max(0, initial=0),
                float(strums[lo:hi, :2].max(initial=0)),
            )


def broad_strumming(rows):
    # Classify the passage before asking what chord or which strings.
    widths = [r.polyphony() for r in rows if r.sweep > 0.35 and r.polyphony() >= 2]
    return len(widths) >= 5 and np.median(widths) >= 4


def attacks(rows, flux, groups):
    hits = []
    for row in rows:
        if row.sweep <= 0.35 or row.polyphony() < 2:
            continue
        peak = round(row.time * 200) - 3
        region = flux[max(0, peak - 120) : peak + 121]
        local = flux[max(0, peak - 9) : max(0, peak + 10)].max(initial=0)
        if not len(region) or local <= 0:
            continue
        # Expanding an existing stroke requires a conspicuous accent.
        if row.tick in groups and local < np.percentile(region, 90):
            continue
        hits.append(row)
    return hits


def held_shape(hits, tuning):
    # A single position must explain most of the pitch evidence in the passage.
    avg = np.mean([r.pitches for r in hits], axis=0)
    options = [
        tuple((6 - i, f, tuning[i] + f) for i, f in enumerate(grip) if f >= 0)
        for grip in shapes().values()
        if hand(grip)
    ]
    if not options:
        return ()

    def fit(shape):
        return sum(avg[m - 21] - 0.2 for _, _, m in shape) / len(shape) ** 0.5

    best = max(options, key=fit)
    ps = [m - 21 for _, _, m in best]
    if sum(avg[ps] > 0.3) < 4 or avg[ps[0]] < 0.2 or sum(avg[ps]) < 0.6 * sum(avg[14:64]):
        return ()
    return best


def contacts(row, shape, original):
    existing = {n['midi'] for n in original}
    expected = {m for _, _, m in shape}
    if not existing <= expected or len(original) != len(existing):
        return ()
    if any(set(n['techniques']) - {'letRing'} for n in original):
        return ()
    struck = {m for m in expected if row.pitches[m - 21] > 0.25}
    if len(struck) < 3:
        return ()
    # Only extend a partial stroke when the outside strings have support.
    if len(struck) >= len(shape) - 1:
        return shape
    span = existing | struck
    return tuple(item for item in shape if min(span) <= item[2] <= max(span))


def echoes(rows, groups, step, flux):
    # Isolated subdivision between four regular strokes. Protect pickups,
    # changes of grip, deliberate mutes and any independent onset evidence.
    for row in rows[1:-1]:
        tick = row.tick
        notes = groups.get(tick)
        if not notes or not notes[0].get('arranged') or any(n['techniques'] for n in notes):
            continue
        if row.sweep > 0.2 or row.pitches[14:64].max() > 0.25:
            continue
        if not all(groups.get(tick + d * step) for d in (-3, -1, 1, 3)):
            continue
        if any(groups.get(tick + d * step) for d in (-2, 2)):
            continue
        left, right = groups[tick - step][0], groups[tick + step][0]
        grip = notes[0].get('rhythmGrip')
        if not grip or not left.get('rhythmGrip') or not right.get('rhythmGrip'):
            continue
        if not tuple(grip) == tuple(left['rhythmGrip']) == tuple(right['rhythmGrip']):
            continue
        center = round(notes[0]['start'] * 200) - 3
        w = round((right['start'] - notes[0]['start']) * 100)
        if w <= 0 or center < 3 * w or center + 3 * w > len(flux):
            continue

        def peak(c, width=w):
            return flux[c - width : c + width].max(initial=0)

        if peak(center) < min(peak(center - 2 * w), peak(center + 2 * w)):
            yield tick


def review(score, index, x, gaps, strums):
    clock = score.get('clock')
    if not clock or not np.any(x) or gaps is None or strums is None:
        return 0, 0
    tr = score['tracks'][index]
    setup = tr['setup']
    tune = [t + setup['capo'] for t in setup['tuning']]
    if (
        list(np.diff(tune)) != [5, 5, 5, 4, 5]
        or min(tune) < 35
        or max(tune) > 80
        or setup['capo'] > 11
    ):
        return 0, 0
    step = clock['pulseTicks'] // 4
    if not step or clock['pulseTicks'] % 4:
        return 0, 0
    groups = defaultdict(list)
    for n in tr['notes']:
        groups[n['tick']].append(n.copy())
    if not groups:
        return 0, 0
    ticks = np.array(sorted(groups))
    flux = transient_curve(x)
    remove = set()
    updates = {}
    for bar in clock['bars']:
        rows = list(pulses(bar, step, gaps, strums))
        remove.update(echoes(rows, groups, step, flux))
        start, end = ticks.searchsorted([bar['tick'], bar['tick'] + bar['ticks']])
        # Previously generated chords are not independent observations.
        if any(n.get('arranged') for k in ticks[start:end] for n in groups[k]):
            continue
        if not broad_strumming(rows):
            continue
        hits = attacks(rows, flux, groups)
        if len(hits) < 3:
            continue
        shape = held_shape([r for r in rows if r.sweep > 0.35 and r.polyphony() >= 2], tune)
        if not shape:
            continue
        # Check that the passage actually contains wide strokes.
        source = [groups[k] for k in ticks[start:end]]
        if not any({n['midi'] for n in g} == {m for _, _, m in shape} for g in source):
            continue
        for row in hits:
            old = groups.get(row.tick, [])
            if row.tick in tr.get('deadStrokes', ()):
                continue
            if not old:
                pos = ticks.searchsorted(row.tick)
                if any(abs(t - row.tick) < step for t in ticks[max(0, pos - 1) : pos + 1]):
                    continue
            choice = contacts(row, shape, old)
            if len(choice) > len(old) and all(
                (n['string'], n['fret'], n['midi']) in choice for n in old
            ):
                updates[row.tick] = (row, choice)
    return apply_changes(score, index, groups, remove, updates, step)


def apply_changes(score, index, groups, remove, updates, step):
    track = score['tracks'][index]
    ticks = sorted((groups.keys() | updates.keys()) - remove)
    starts = [
        min(n['start'] for n in groups[t]) if t in groups else updates[t][0].time for t in ticks
    ]
    notes = []
    last = {}
    changed = 0
    for j, tick in enumerate(ticks):
        old = groups.get(tick, [])
        new = old
        if tick in updates:
            row, shape = updates[tick]
            start = starts[j]
            end = min(
                score['duration'],
                start + 0.4,
                starts[j + 1] if j + 1 < len(ticks) else score['duration'],
            )
            length = min(
                4 * step,
                (
                    ticks[j + 1]
                    if j + 1 < len(ticks)
                    else score['clock']['bars'][-1]['tick'] + score['clock']['bars'][-1]['ticks']
                )
                - tick,
            )
            busy = [n for n in last.values() if n['end'] > start or n['tick'] + n['ticks'] > tick]
            played = {n['string'] for n in old}
            added = {s for s, _, _ in shape} - played
            if (
                start >= 0
                and end > start
                and length > 0
                and all(
                    n['start'] < start and n['string'] in {s for s, _, _ in shape} for n in busy
                )
            ):
                for n in busy:
                    if n['string'] not in added:
                        continue
                    n['end'] = min(start, n['end'])
                    n['physicalSeconds'] = n['end'] - n['start']
                    n['ticks'] = min(tick - n['tick'], n['ticks'])
                new = old + [
                    {
                        'tick': tick,
                        'ticks': length,
                        'start': start,
                        'end': end,
                        'physicalSeconds': end - start,
                        'midi': m,
                        'string': s,
                        'fret': f,
                        'strength': float(row.pitches[m - 21]),
                        'techniques': [],
                        'kind': 'simultaneous',
                    }
                    for s, f, m in shape
                    if s in added
                ]
                changed += 1
        for n in new:
            last[n['string']] = n
            notes.append(n)
    if changed or remove:
        track['notes'] = notes
        track['bars'] = written_bars(notes, score['clock']['bars'])
        validate(score)
    return changed, len(remove)
