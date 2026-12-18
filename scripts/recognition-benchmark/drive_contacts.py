"""Review string attacks in previously arranged, distorted guitar passages."""

from collections import Counter, defaultdict

import numpy as np
from fretboard import hand
from notation import written_bars
from score import validate
from stroke_decisions import pulses


def dyads(run):
    # Check moving inner voices locally, using a consensus over neighbouring attacks.
    for j, (group, row, _) in enumerate(run):
        if len(group) != 2 or group[1]['midi'] - group[0]['midi'] != 7:
            continue
        peers = [
            obs
            for g, _, obs in run[max(0, j - 3) : j + 4]
            if len(g) == 2 and g[1]['midi'] == group[1]['midi']
        ]
        if len(peers) < 4:
            continue

        counts = Counter(m for obs in peers for m in obs)
        low, high = [n['midi'] for n in group]
        if counts[high] * 5 > len(peers) or counts[low + 12] * 3 < 2 * len(peers):
            continue
        changes = [d for d in (-1, 1) if counts[high + d] * 3 >= 2 * len(peers)]
        if len(changes) != 1:
            continue
        index, delta = 1, changes[0]
        n = group[index]
        fret = n['fret'] + delta
        if not 0 <= fret <= 24:
            continue
        new = group.copy()
        new[index] = dict(n, midi=n['midi'] + delta, fret=fret)
        new[index].pop('pitch', None)
        if hand(
            tuple(next((m['fret'] for m in new if m['string'] == s), -1) for s in range(6, 0, -1))
        ):
            yield row.tick, new


def contacts(run, tune):
    """Separate picked strings from broad strokes over one held grip."""
    if len(run) < 4:
        return
    if len(run[0][0]) == 2:
        if any(g[0].get('arranged') for g, _, _ in run):
            yield from dyads(run)
        return
    base = run[0][0][0]['midi']
    power = [base, base + 7, base + 12]
    levels = np.stack([row.pitches[np.array(power) - 21] for _, row, _ in run])
    active = levels > 0.3
    # A moving onset across a held grip can be buried in ringing strings.
    picking = (
        np.median(active.sum(1)) <= 2
        and len(set(levels[levels.max(1) > 0.4].argmax(1))) == 3
        and sum(row.polyphony() >= 4 for _, row, _ in run) < len(run) / 2
    )
    for (group, row, votes), energy in zip(run, levels):
        notes = [n['midi'] for n in group]
        if notes == power and picking and energy.max() > 0.4:
            keep = [n for n, e in zip(group, energy) if e >= 0.25 * energy.max()]
            if len(keep) < 3 and keep != [group[0], group[-1]]:
                if len(keep) == 1:
                    keep = [dict(keep[0], kind='single')]
                yield row.tick, keep
            continue
        if len(group) not in (3, 4) or notes[:3] != power:
            continue
        grip = group[0]['rhythmGrip']
        shape = [(6 - j, f, tune[j] + f) for j, f in enumerate(grip) if f >= 0]
        if (
            len(shape) < 5
            or not hand(tuple(grip))
            or shape[: len(group)] != [(n['string'], n['fret'], n['midi']) for n in group]
        ):
            continue
        # Require upper-string support beyond a repeated octave of the bass.
        m2 = shape[4][2]
        if not 21 <= m2 <= 108:
            continue
        if any(any(n['midi'] not in [m for _, _, m in shape] for n in g) for g, _, _ in run):
            continue
        if not any([n['midi'] for n in g] == [m for _, _, m in shape[:5]] for g, _, _ in run):
            continue
        if not (m2 in votes or row.pitches[m2 - 21] > 0.3):
            continue
        new = group.copy()
        for string, fret, m in shape[len(group) : 5]:
            n = dict(group[0], string=string, fret=fret, midi=m)
            n.pop('pitch', None)
            n.pop('id', None)
            new.append(n)
        yield row.tick, new


def review(score, index, gaps, strums, predictions):
    clock = score.get('clock')
    if not clock or clock['pulseTicks'] % 4 or not len(predictions):
        return 0, 0, 0
    track = score['tracks'][index]
    tune = [f + track['setup']['capo'] for f in track['setup']['tuning']]
    if len(tune) != 6:
        return 0, 0, 0
    step = clock['pulseTicks'] // 4
    rows = {r.tick: r for b in clock['bars'] for r in pulses(b, step, gaps, strums)}
    groups = defaultdict(list)
    for n in track['notes']:
        groups[n['tick']].append(n)
    pr = np.asarray(predictions)
    pr = pr[np.argsort(pr[:, 0])]
    runs = []
    dead = set(track.get('deadStrokes', ()))
    last = None
    for t, g in sorted(groups.items()):
        g = sorted(g, key=lambda n: n['midi'])
        grip = g[0].get('rhythmGrip')
        if (
            len(g) < 2
            or (len(g) > 2 and (not grip or len(grip) != 6 or not g[0].get('arranged')))
            or t in dead
            or t not in rows
            or not 21 <= g[0]['midi'] <= 96
            or any(n['techniques'] for n in g)
        ):
            last = None
            continue
        row = rows[t]
        lo, hi = pr[:, 0].searchsorted([row.time - 0.055, row.time + 0.055])
        key = (g[0]['midi'], tuple(grip) if len(g) > 2 else len(g))
        if key != last or t - runs[-1][-1][1].tick > clock['pulseTicks']:
            runs.append([])
        runs[-1].append((g, row, set(pr[lo:hi, 1])))
        last = key
    occupied = {
        (n['tick'], n['midi'])
        for j, tr in enumerate(score['tracks'])
        if j != index
        for n in tr['notes']
    }
    added = removed = corrected = 0
    templates = defaultdict(list)
    for g in groups.values():
        if len(g) >= 4:
            ns = tuple(sorted(n['midi'] for n in g))
            templates[ns[:3]].append(ns[3])
    for run in runs:
        for tick, new in contacts(run, tune):
            old = groups[tick]
            delta = len(new) - len(old)
            if any((tick, n['midi']) in occupied and n not in old for n in new):
                continue
            if delta > 0:
                options = templates[tuple(n['midi'] for n in new[:3])]
                if 2 * options.count(new[3]['midi']) <= len(options):
                    continue
                strings = {n['string'] for n in new[len(old) :]}
                n = new[0]
                if any(
                    m['string'] in strings
                    and (
                        m['tick'] < tick + n['ticks']
                        and tick < m['tick'] + m['ticks']
                        or m['start'] < n['end']
                        and n['start'] < m['end']
                    )
                    for batch in groups.values()
                    for m in batch
                ):
                    continue
            corrected += int(delta == 0)
            added += max(delta, 0)
            removed += max(-delta, 0)
            groups[tick] = new
    if added or removed or corrected:
        track['notes'] = [n for t in sorted(groups) for n in groups[t]]
        track['bars'] = written_bars(track['notes'], clock['bars'])
        validate(score)
    return added, removed, corrected
