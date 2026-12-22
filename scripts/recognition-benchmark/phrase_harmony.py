"""Decode triad sequences and check alternative frets on the same strings."""

from collections import Counter, defaultdict

import numpy as np
from fretboard import hand
from notation import written_bars
from phrase_evidence import playable, scale
from score import validate

TRIADS = [{root, (root + third) % 12, (root + 7) % 12} for root in range(12) for third in (3, 4)]


def sequence(chords, heard, allowed):
    # Count octave doublings just once. They can come from distortion.
    features = np.zeros((len(chords), 12))
    for j, (grip, attacks) in enumerate(zip(chords, heard)):
        for m in {m % 12 for m in attacks}:
            features[j, m] += 1
        for m in {m % 12 for m in grip}:
            features[j, m] += 0.35
    templates = np.array([[k in chord for k in range(12)] for chord in TRIADS], float)
    scores = features @ templates.T
    if allowed:
        scores -= np.array([len(c - allowed) for c in TRIADS]) * 0.22
    # Prefer shared tones and avoid switching at every strum.
    cost = 0.4 * (3 - templates @ templates.T) + 1.25 * (1 - np.eye(len(TRIADS)))
    history = []
    state = scores[0]
    for s in scores[1:]:
        paths = state[:, None] - cost
        history.append(paths.argmax(0))
        state = paths.max(0) + s
    path = [state.argmax()]
    for prev in history[::-1]:
        path.append(prev[path[-1]])
    return [TRIADS[k] for k in path[::-1]]


def position(group):
    return min((n['fret'] for n in group if n['fret']), default=0)


def propose(group, triad, votes, count, actual, tune):
    ordered = sorted(group, key=lambda n: -n['string'])
    high = ordered[-1]
    if not high.get('arranged'):
        return group
    prev = ordered[-2]
    if prev['string'] - high['string'] < 2 or high['midi'] - prev['midi'] < 10:
        return group
    if high['midi'] % 12 not in {u['midi'] % 12 for u in ordered[:-1]}:
        return group
    if not all(n['midi'] % 12 in triad for n in ordered[:-1]):
        return group
    result = ordered[:-1]
    if len(result) >= 2:
        for s in range(prev['string'] - 1, high['string'], -1):
            low = tune[6 - s]
            options = [
                m
                for m in range(result[-1]['midi'] + 1, high['midi'])
                if m % 12 in triad
                and low <= m <= low + position(result) + 3
                and votes[m] * 2 >= count
                and m in actual
            ]
            if not options:
                break
            m = min(options, key=lambda p: (-votes[p], p))
            fixed = dict(high, string=s, midi=m, fret=m - low)
            for key in ('id', 'pitch', 'positions'):
                fixed.pop(key, None)
            result.append(fixed)
    return result


def review(score, index, predictions):
    tr = score['tracks'][index]
    pr = np.asarray(predictions)
    if not len(pr) or not score.get('clock'):
        return 0
    allowed = scale(pr)
    occupied = {
        (n['tick'], n['midi'])
        for j, other in enumerate(score['tracks'])
        if j != index
        for n in other['notes']
    }
    tune = [f + tr['setup']['capo'] for f in tr['setup']['tuning']]
    reserved = defaultdict(list)
    for n in tr['notes']:
        reserved[n['string']].append(n)
    groups = defaultdict(list)
    for n in tr['notes']:
        groups[n['tick']].append(n)
    phrases = []
    prev = None
    for t, g in sorted(groups.items()):
        if len(g) < 2 or t in tr.get('deadStrokes', ()):
            prev = None
            continue
        if prev is None or t - prev > score['ppq']:
            phrases.append([])
        phrases[-1].append(t)
        prev = t
    changes = 0
    for ticks in phrases:
        if len(ticks) < 3:
            continue
        chords = [{n['midi'] for n in groups[t]} for t in ticks]
        heard = [set(map(int, pr[abs(pr[:, 0] - groups[t][0]['start']) < 0.055, 1])) for t in ticks]
        path = sequence(chords, heard, allowed)
        for j, t in enumerate(ticks):
            g = groups[t]
            if any(n['techniques'] for n in g) or not any(n.get('arranged') for n in g):
                continue
            peers = [j]
            for d in (-1, 1):
                for k in range(j + d, j + 5 * d, d):
                    if not 0 <= k < len(ticks) or path[k] != path[j]:
                        break
                    peers.append(k)
            if len(peers) < 3:
                continue
            votes = Counter(m for k in peers for m in heard[k])
            new = propose(g, path[j], votes, len(peers), heard[j], tune)
            changed = [n for n in g if n not in new]
            if not changed or any((t, n['midi']) in occupied for n in changed):
                continue
            extra = [n for n in new if n not in g]
            if any(
                (t, n['midi']) in occupied
                or n['fret'] > 24 - tr['setup']['capo']
                or any(
                    u['string'] == n['string']
                    and (
                        (u['start'] < n['end'] and u['end'] > n['start'])
                        or (
                            u['tick'] < n['tick'] + n['ticks']
                            and u['tick'] + u['ticks'] > n['tick']
                        )
                    )
                    for u in reserved[n['string']]
                )
                for n in extra
            ):
                continue
            if extra and not playable(groups, g, new, extra):
                continue

            def difficulty(grip, ticks=ticks, j=j):
                shape = [-1] * 6
                for n in grip:
                    shape[6 - n['string']] = n['fret']
                fingers = hand(tuple(shape))
                if not fingers:
                    return 100
                return fingers[0] + 0.25 * sum(
                    abs(position(grip) - position(groups[ticks[k]]))
                    for k in [j - 1, j + 1]
                    if 0 <= k < len(ticks)
                )

            if difficulty(new) > difficulty(g) + 1:
                continue
            for n in extra:
                reserved[n['string']].append(n)
            groups[t] = new
            changes += len(changed)
    if changes:
        tr['notes'] = [n for t in sorted(groups) for n in groups[t]]
        tr['bars'] = written_bars(tr['notes'], score['clock']['bars'])
        validate(score)
    return changes
