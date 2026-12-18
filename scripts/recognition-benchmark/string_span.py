"""Estimate a distorted strum's span independently of sustained pitch candidates."""

from collections import defaultdict

import numpy as np
from fretboard import RATE
from notation import written_bars
from phrase_evidence import playable
from score import validate
from stroke_decisions import pulses


def fresh(x, t, midi):
    # Energy change of partials relative to the rising harmonic background.
    k = round(t * RATE)
    size = 1536
    if k < size or k + size > len(x):
        return np.zeros(len(midi))
    frames = x[k - size : k + size].reshape(2, size, -1)
    power = np.linalg.norm(
        np.fft.rfft(frames * np.hanning(size)[None, :, None], 8192, axis=1), axis=2
    )
    hz = 440 * 2 ** ((np.array(midi)[:, None] - 69) / 12) * np.arange(1, 7)
    bins = np.rint(hz * 8192 / RATE).astype(int)
    valid = bins < 4000
    bins = bins.clip(0, 4000)
    peaks = np.maximum.reduce([power[:, bins + j] for j in (-1, 0, 1)])
    floor = (power[:, bins - 9] + power[:, bins + 9]) / 2
    rise = (peaks[1] - np.maximum(floor[1], peaks[0])) / (peaks[1] + 0.04 * power[1].max() + 1e-6)
    return (np.maximum(0, rise) * valid).sum(1)


def propose(g, shape, tune, r, width, x, narrow):
    ids = [j for j, f in enumerate(shape) if f >= 0]
    midi = [tune[j] + shape[j] for j in ids]
    notes = {n['midi'] for n in g}
    if not midi or min(midi) < 21 or max(midi) >= 21 + len(r.pitches):
        return g
    if not notes <= set(midi) or len(notes) != len(g):
        return g
    # A wide stroke must have simultaneous pitch onsets and a strum transient.
    if (
        len(g) >= 3
        and width >= 4
        and r.polyphony() >= 3
        and r.sweep > 0.35
        and min(notes) == midi[0]
    ):
        strengths = fresh(x, r.time, midi)
        new = g.copy()
        for l, m in enumerate(midi[:5]):
            if m <= max(notes):
                continue
            if strengths[l] < 0.25 and r.pitches[m - 21] < 0.25:
                break
            j = ids[l]
            n = dict(g[0], midi=m, string=6 - j, fret=shape[j])
            for key in ('id', 'pitch', 'positions'):
                n.pop(key, None)
            new.append(n)
        return new
    # Isolated upper partials in a power-chord run can imply a false full grip.
    if not narrow or len(g) < 4 or width > 3 or r.polyphony() >= 3:
        return g
    root = midi[0]
    target = [root, root + 7]
    if width >= 3 and root in notes:
        target.append(root + 12)
    if not set(target) <= set(midi):
        return g
    strengths = fresh(x, r.time, midi)
    if not any(strengths[midi.index(m)] > 0.25 or r.pitches[m - 21] > 0.25 for m in target):
        return g
    new = []
    for m in target:
        j = ids[midi.index(m)]
        old = next((n for n in g if n['midi'] == m), None)
        if old:
            new.append(old)
        else:
            n = dict(g[0], midi=m, string=6 - j, fret=shape[j])
            for key in ('id', 'pitch', 'positions'):
                n.pop(key, None)
            new.append(n)
    return new


def is_power(h):
    pitches = sorted(n['midi'] for n in h)
    return [m - pitches[0] for m in pitches] in ([0, 7], [0, 7, 12])


def review(score, index, x, gaps, strums):
    clock = score.get('clock')
    if not clock or not clock['pulseTicks'] or clock['pulseTicks'] % 4:
        return 0
    tr = score['tracks'][index]
    tune = [f + tr['setup']['capo'] for f in tr['setup']['tuning']]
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
    rows = []
    for bar in clock['bars']:
        for r in pulses(bar, clock['pulseTicks'] // 4, gaps, strums):
            g = groups.get(r.tick)
            if (
                not g
                or not g[0].get('rhythmGrip')
                or r.tick in dead
                or any(n['techniques'] for n in g)
            ):
                continue
            rows.append((r, g))
    count = 0
    for j, (r, g) in enumerate(rows):
        if not all(n.get('arranged') for n in g):
            continue
        # Read neighbours from the original pass so edits cannot reinforce each other.
        near = [
            h
            for u, h in rows[max(0, j - 6) : j + 7]
            if u.tick != r.tick and abs(u.time - r.time) < 2.5
        ]
        neighbours = [len(h) for h in near]
        context = [
            h
            for u, h in rows[max(0, j - 16) : j + 17]
            if u.tick != r.tick and abs(u.time - r.time) < 6
        ]
        narrow = sum(len(h) == 2 and abs(h[0]['midi'] - h[1]['midi']) == 7 for h in context) >= max(
            2, len(context) / 5
        )
        if len(neighbours) < 5:
            continue
        narrow = narrow or sum(map(is_power, near)) > len(near) / 2
        if (
            len(g) >= 4
            and sum({u['midi'] for u in h} == {u['midi'] for u in g} for h in near) >= 3
            and min(n['midi'] for n in g)
            == min((tune[k] + f for k, f in enumerate(g[0]['rhythmGrip']) if f >= 0), default=None)
        ):
            continue
        narrow = narrow and sum(len(h) >= 4 for h in context) < len(context) / 2
        new = propose(g, g[0]['rhythmGrip'], tune, r, np.median(neighbours), x, narrow)
        if new == g:
            continue
        if len(new) > len(g) and not any(
            {u['midi'] for u in new} <= {u['midi'] for u in h} for h in near
        ):
            continue
        added = [n for n in new if n not in g]
        if len({n['string'] for n in new}) != len(new):
            continue
        if any(
            (r.tick, n['midi']) in occupied
            or n['fret'] > 24 - tr['setup']['capo']
            or any(
                u['string'] == n['string']
                and (
                    (u['start'] < n['end'] and u['end'] > n['start'])
                    or (u['tick'] < n['tick'] + n['ticks'] and u['tick'] + u['ticks'] > n['tick'])
                )
                for t, ns in groups.items()
                if t != r.tick
                for u in ns
            )
            for n in added
        ):
            continue
        if added and not playable(groups, g, new, added):
            continue
        groups[r.tick] = new
        count += 1
    if count:
        tr['notes'] = [n for t in sorted(groups) for n in groups[t]]
        tr['bars'] = written_bars(tr['notes'], clock['bars'])
        validate(score)
    return count
