"""Joint chord and string decisions for dense strumming, after onset decoding."""

from collections import defaultdict
from itertools import combinations

import numpy as np
from fretboard import release
from phrase_hand import revoice
from string_sweep import apply_run, positions


def chord_classes(label):
    # Klangio orders major then minor, both starting at C.
    return {label % 12, (label + 7) % 12, (label + (4 if label < 12 else 3)) % 12}


def revise_grips(track, frames, gaps, strokes, chords, duration):
    if chords.shape != (len(gaps), 24) or strokes.shape != (len(gaps), 3):
        raise ValueError('Expected aligned 100 Hz chord, stroke and pitch predictions')
    original = defaultdict(set)
    for n in track['notes']:
        original[n['tick']].add(n['midi'])
    _review(track, frames, gaps, strokes, chords, duration, original)
    changed = revoice(track, strokes)
    if changed:
        # Reconsider blocked candidates only where the hand assignment changed.
        # Recovered pitches cannot vote for another addition in the second pass.
        _review(track, frames, gaps, strokes, chords, duration, original, changed)


def _review(track, frames, gaps, strokes, chords, duration, original, changed=None):
    by_tick = defaultdict(list)
    for n in track['notes']:
        by_tick[n['tick']].append(n)
    groups = [by_tick[k] for k in sorted(by_tick)]
    times = np.array([np.median([n['start'] for n in g]) for g in groups])
    shapes = [{n['midi'] for n in g} for g in groups]
    observed = [original[g[0]['tick']] for g in groups]
    setup = track['setup']
    tuning = tuple(setup['tuning'])
    windows = [slice(max(0, round(t * 100) - 5), round(t * 100) + 6) for t in times]
    evidence = [chords[w].max(axis=0) for w in windows]
    # Read only frozen observations, even after replacing an earlier voicing.
    for i in range(len(groups)):
        g = groups[i]
        if changed is not None and g[0]['tick'] not in changed:
            continue
        if len(g) < 2 or len(shapes[i]) != len(g) or strokes[windows[i], :2].max() < 0.3:
            continue
        t = times[i]
        a, b = times.searchsorted([t - 1.25, t + 1.25])
        near = [j for j in range(a, b) if j != i and len(observed[j]) >= 2]
        if len(near) < 2:
            continue
        scores = evidence[i] + 0.5 * np.mean([evidence[j] for j in near], axis=0)
        label = int(scores.argmax())
        if evidence[i][label] < 0.3:
            continue
        root = label % 12
        pcs = chord_classes(label)
        peers = [j for j in near if evidence[j][label] > 0.2]
        if not peers:
            continue
        current = {n['midi']: n for n in g}
        core = sorted(m for m in current if m % 12 in pcs)
        if len(core) < 2 or not any(m % 12 == root for m in core):
            continue
        prob = gaps[windows[i]].max(axis=0)
        # Preserve extensions confirmed on adjacent strokes.
        held = {m for m in current if any(m in observed[j] for j in peers)}
        base = set(core) | held
        base.update(m for m in current if prob[m - 21] >= 0.65 or current[m].get('phaseReset'))
        # Compare a doubled fifth below the root to neighboring root-position grips.
        if (
            len(core) >= 3
            and core[0] % 12 == (root + 7) % 12
            and core[1] % 12 == root
            and core[0] + 12 in core
            and any(min(observed[j]) == core[1] for j in peers)
            and not current[core[0]].get('phaseReset')
            and prob[core[0] - 21] < 0.65
        ):
            base.discard(core[0])
        proposals = {
            m
            for j in peers
            for m in observed[j]
            if m % 12 in pcs and min(base) < m <= 88 and m not in current
        }
        extra = {}
        lo, hi = frames[:, 0].searchsorted([t - 0.045, t + 0.045])
        for m in sorted(proposals):
            if (
                prob[m - 21] < 0.15
                or hi <= lo
                or any(m in shapes[j] and abs(times[j] - t) < 0.12 for j in range(a, b))
            ):
                continue
            k = int(lo + frames[lo:hi, m + 68].argmax())
            ridge = frames[k : k + 7, m - 20]
            if frames[k, m + 68] < 0.35 or np.count_nonzero(ridge > 0.15) < 3:
                continue
            note = {
                'start': float(frames[k, 0]),
                'midi': m,
                'frame': k,
                'level': float(ridge.max()),
                'techniques': [],
                'strength': float(prob[m - 21]),
                'kind': 'strum',
                'tick': g[0]['tick'],
                'ticks': min(n['ticks'] for n in g),
                'recovered': True,
                'jointGrip': True,
            }
            note['end'] = note['ridgeEnd'] = min(duration, release(frames, note))
            extra[m] = note
        if not extra and base == shapes[i]:
            continue
        choices = []
        for count in range(min(6 - len(base), len(extra)) + 1):
            for add in combinations(extra, count):
                pitches = tuple(sorted(base.union(add)))
                for shape, cost in positions(pitches, tuning, setup['capo']):
                    slots = [(6 - s, f) for s, f in enumerate(shape) if f >= 0]
                    value = sum(0.4 + float(prob[m - 21]) for m in add) - cost
                    trial = []
                    for m, (s, f) in zip(pitches, slots):
                        n = current[m] if m in current else extra[m]
                        if m in current and n['string'] != s:
                            value -= 0.25
                        trial.append(dict(n, string=s, fret=f))
                    choices.append((value, trial))
        for _, trial in sorted(choices, key=lambda pair: -pair[0]):
            if {n['midi'] for n in trial} == shapes[i]:
                break
            if apply_run(groups, i, i + 1, {i: trial}, setup, duration):
                if all(
                    n['midi'] not in current
                    or (n['end'], n['ticks'])
                    == (current[n['midi']]['end'], current[n['midi']]['ticks'])
                    for n in groups[i]
                ):
                    break
                groups[i] = g
    track['notes'] = sorted((n for g in groups for n in g), key=lambda n: n['start'])
