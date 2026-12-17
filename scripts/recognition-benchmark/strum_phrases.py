"""Review repeated strumming phrases on the inferred musical clock."""

from bisect import bisect_left
from collections import Counter, defaultdict

import numpy as np
from fretboard import release
from score import validate
from weak_attacks import local_flux


def similarity(x, y):
    return 2 * len(x & y) / max(1, len(x) + len(y))


def patterns(bars, groups):
    ticks = sorted(groups)
    shapes = []
    for bar in bars:
        start = bar['tick']
        stop = start + bar['ticks']
        shapes.append(
            {
                k - start
                for k in ticks[bisect_left(ticks, start) : bisect_left(ticks, stop)]
                if len(groups[k]) >= 2
            }
        )
    for i, row in enumerate(shapes):
        if len(row) < 4:
            continue
        matches = []
        for j, other in enumerate(shapes):
            if i == j or bars[i]['ticks'] != bars[j]['ticks'] or len(row & other) < 4:
                continue
            # Compare both sides of the target bar, allowing phrase boundaries.
            context = [
                similarity(shapes[i + d], shapes[j + d])
                for d in (-1, 1)
                if 0 <= i + d < len(bars) and 0 <= j + d < len(bars)
            ]
            if similarity(row, other) >= 0.7 and max(context, default=0) >= 0.7:
                matches.append(j)
        if len(matches) < 3:
            continue
        counts = Counter(k for j in matches for k in shapes[j])
        for phase, votes in counts.most_common():
            if votes >= 3 and bars[i]['tick'] + phase not in groups:
                yield (
                    bars[i],
                    phase,
                    [bars[j]['tick'] + phase for j in matches if phase in shapes[j]],
                )


def review_repeats(track, clock, duration, audio, frames, predictions, strokes, gaps):
    groups = defaultdict(list)
    for n in track['notes']:
        groups[n['tick']].append(n)
    ticks = sorted(groups)
    order = sorted(predictions)
    starts = [n[0] for n in order]
    additions = []
    occupied_gaps = set()
    for bar, phase, peers in patterns(clock['bars'], groups):
        tick = bar['tick'] + phase
        if tick in groups:
            continue
        idx = bisect_left(ticks, tick)
        if idx in occupied_gaps or not 0 < idx < len(ticks):
            continue
        before = groups[ticks[idx - 1]]
        after = groups[ticks[idx]]
        if min(len(before), len(after)) < 2:
            continue
        t = float(np.interp(phase, np.linspace(0, bar['ticks'], len(bar['beats'])), bar['beats']))
        if min(t - before[-1]['start'], after[0]['start'] - t) < 0.12:
            continue
        j = round(t * 100)
        w = slice(max(0, j - 5), j + 6)
        if j + 5 >= len(strokes) or strokes[w, 2].max() > 0.35:
            continue
        pitches = {n['midi']: n for n in before}
        hits = [
            (a, m, b)
            for a, m, b in order[bisect_left(starts, t - 0.05) : bisect_left(starts, t + 0.05)]
            if m in pitches and b - a >= 0.05 and not set(pitches[m]['techniques']) - {'letRing'}
        ]
        # Transfer relative chord intervals, never absolute notes, from
        # repeats that also rearticulate the preceding grip.
        support = Counter()
        for u in peers:
            pi = bisect_left(ticks, u)
            if not pi:
                continue
            grip = {n['midi'] for n in groups[ticks[pi - 1]]}
            common = grip & {n['midi'] for n in groups[u]}
            if len(common) >= 2:
                support.update(m - min(grip) for m in common)
        if not support:
            continue
        lo, hi = frames[:, 0].searchsorted([t - 0.05, t + 0.05])
        if hi <= lo:
            continue
        flux = local_flux(audio, t)
        if flux < 1.0:
            continue
        confidence = gaps[w].max(0)
        strong = {m: (a, m, b) for a, m, b in hits}
        detected = []
        for m, n in pitches.items():
            if set(n['techniques']) - {'letRing'}:
                continue
            count = support[m - min(pitches)]
            k = int(lo + frames[lo:hi, m + 68].argmax())
            attack = frames[k, m + 68]
            if m in strong:
                if count or confidence[m - 21] >= 0.4:
                    detected.append(strong[m])
            elif (
                count >= 2
                and count * 2 >= len(peers)
                and attack >= 0.3
                and (flux >= 1.5 or confidence[m - 21] >= 0.3)
            ):
                start = float(frames[k, 0])
                # Estimate the release from the pitch ridge. Do not sustain
                # a weak pick across the next attack by default.
                ridge = frames[k : k + 7, m - 20]
                if np.count_nonzero(ridge > 0.12) < 3:
                    continue
                stop = release(frames, {'frame': k, 'midi': m, 'level': float(ridge.max())})
                detected.append((start, m, min(stop, after[0]['start'])))
        if len(detected) < 2:
            continue
        trial = []
        updates = []
        for start, m, end in detected:
            n = pitches[m]
            limit = min([end, duration] + [e['start'] for e in after if e['string'] == n['string']])
            if limit - start < 0.05:
                continue
            trial.append(
                {
                    'start': start,
                    'midi': m,
                    'string': n['string'],
                    'fret': n['fret'],
                    'end': limit,
                    'ridgeEnd': end,
                    'physicalSeconds': limit - start,
                    'tick': tick,
                    'ticks': ticks[idx] - tick,
                    'techniques': [],
                    'kind': 'strum',
                    'phraseRepeat': True,
                }
            )
            updates.append((n, start))
        if len(trial) < 2:
            continue
        # Rearticulation ends only the previous notes on the same strings.
        # Reject a conflicting grip atomically, retaining the original tails.
        saved = [(n, n.copy()) for n, start in updates]
        for n, start in updates:
            n['end'] = min(n['end'], start)
            n['physicalSeconds'] = n['end'] - n['start']
            n['ticks'] = min(n['ticks'], tick - n['tick'])
        try:
            notes = sorted(track['notes'] + additions + trial, key=lambda n: n['start'])
            validate(
                {
                    'clock': None,
                    'duration': duration,
                    'tracks': [{'setup': track['setup'], 'notes': notes}],
                }
            )
        except ValueError:
            for n, old in saved:
                n.clear()
                n.update(old)
        else:
            additions.extend(trial)
            occupied_gaps.add(idx)
    track['notes'] = sorted(track['notes'] + additions, key=lambda n: n['start'])
