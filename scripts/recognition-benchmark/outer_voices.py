"""Look for a repeated ringing string across moving power-chord shapes."""

from collections import Counter, defaultdict
from itertools import groupby

import numpy as np
from fretboard import RATE, hand
from muted_strokes import features
from notation import written_bars
from rhythm_edition import shapes
from score import validate


def spectra(audio, times):
    # Relative salience and onset of each pitch after removing nearby spectral floor.
    notes = np.arange(35, 85)
    f = 440 * 2 ** ((notes - 69) / 12)
    bins = f * 8192 / RATE
    win = np.hanning(2400)
    out = []
    for t in times:
        k = round(t * RATE)
        x = audio[max(k - 2400, 0) : k + 2400]
        if len(x) != 4800:
            out.append(np.zeros((2, len(notes))))
            continue
        spec = np.abs(np.fft.rfft(x.reshape(2, -1) * win, 8192))
        mags = np.array([np.interp(bins, np.arange(len(r)), r) for r in spec])
        sal = np.maximum(0, mags - 0.5 * (np.roll(mags, 1, 1) + np.roll(mags, -1, 1)))
        scale = sal[1].max() + 1e-7
        out.append(np.stack([sal[1], np.maximum(0, sal[1] - sal[0])]) / scale)
    return np.array(out)


def power(g):
    low = min(n['midi'] for n in g)
    return low if {n['midi'] - low for n in g} == {0, 7, 12} and len(g) == 3 else None


def pedal(groups, sal, tuning):
    # Find upper strings audible over different low notes, including positions
    # where their fundamental isn't an overtone of any lower voice.
    support = defaultdict(list)
    for i, g in enumerate(groups):
        low = power(g)
        if low is None or any(n['techniques'] for n in g):
            continue
        support[low].append(i)
    if len(support) < 3:
        return {}
    result = {}
    for s in range(1, 5):
        midi = tuning[6 - s]
        if not 35 <= midi < 85:
            continue
        scores = []
        for low, indices in support.items():
            if len(indices) < 4 or midi < low + 7:
                continue
            level, growth = sal[indices, :, midi - 35].mean(axis=0)
            harmonic = (midi - low) % 12 in (0, 7)
            scores.append((low, level, growth, harmonic))
        if len(scores) < 3:
            continue
        if not any(level > 0.12 and not harmonic for low, level, growth, harmonic in scores):
            continue
        result[s] = scores
    return result


def open_grips(gs, sal, tune, bars, audio):
    starts = np.array([b['tick'] for b in bars])
    bank = []
    for grip in shapes().values():
        if 0 not in grip or max(tune) + max(grip) >= 85:
            continue
        bank.append([(6 - j, f, tune[j] + f) for j, f in enumerate(grip) if f >= 0])
    proposed = {}
    spec = features(audio, [g[0]['start'] for g in gs])
    for _, it in groupby(
        range(len(gs)), key=lambda j: starts.searchsorted(gs[j][0]['tick'], 'right')
    ):
        ids = list(it)
        if len(ids) < 5 or sum(len(gs[j]) >= 3 for j in ids) < len(ids) * 0.5:
            continue
        tone = np.median(spec[ids], axis=0)
        if any('palmMute' in n['techniques'] for j in ids for n in gs[j]):
            continue
        if tone[3] > -17 or tone[0] < 0:
            continue
        counts = Counter(n['midi'] for j in ids for n in gs[j])
        levels = sal[ids, 0].mean(axis=0)
        candidates = []
        for shape in bank:
            mids = {m for s, f, m in shape}
            explained = sum(counts[m] for m in mids) / counts.total()
            if explained < 0.7 or sum(counts[m] > 0 for m in mids) < 3:
                continue
            signal = sum(levels[m - 35] for m in mids) / len(mids)
            # Confirm both outer voices in the passage before extending partial strokes.
            if any(counts[m] < 2 and levels[m - 35] < 0.10 for m in [min(mids), max(mids)]):
                continue
            candidates.append((explained + signal, shape))
        if not candidates:
            continue
        shape = max(candidates)[1]
        mids = {m for s, f, m in shape}
        # Alternating bass and treble strokes do not establish a full strum.
        # Require overlapping strokes connecting the two pitch ranges.
        ranges = [{n['midi'] for n in gs[k]} & mids for k in ids]
        if not connected(ranges):
            continue
        for j in ids:
            g = gs[j]
            found = {n['midi'] for n in g}
            if any(n.get('techniques') for n in g) or found == mids:
                continue
            missing = mids - found
            if not any(sal[j, 0, m - 35] > 0.10 or sal[j, 1, m - 35] > 0.05 for m in missing):
                continue
            if len(found) >= 2 and found.issubset(mids):
                proposed[j] = shape
    return proposed


def connected(ranges):
    remaining = set().union(*ranges)
    if not remaining:
        return False
    seen = {remaining.pop()}
    while remaining:
        previous = len(seen)
        for notes in ranges:
            if notes & seen:
                seen.update(notes)
        if len(seen) == previous:
            return False
        remaining -= seen
    return True


def apply_grips(score, index, gs, proposed):
    tr = score['tracks'][index]
    notes = []
    count = 0
    for j, g in enumerate(gs):
        if j in proposed:
            shape = proposed[j]
            start = min(n['start'] for n in g)
            tick = g[0]['tick']
            end = min(n['end'] for n in g)
            stop = min(n['ticks'] for n in g)
            if j + 1 < len(gs):
                end = min(end, min(n['start'] for n in gs[j + 1]))
                stop = min(stop, gs[j + 1][0]['tick'] - tick)
            busy = [n for n in notes if n['end'] > start or n['tick'] + n['ticks'] > tick]
            if not busy and stop > 0 and end > start:
                old = {(n['string'], n['midi']): n for n in g}
                g = [
                    old.get(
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
        notes.extend(g)
    if count:
        tr['notes'] = notes
        tr['bars'] = written_bars(notes, score['clock']['bars'])
        validate(score)
    return count


def repeated_picks(gs, bars, sal):
    # Infer the picking cycle from each phrase; its length can differ from a beat.
    starts = np.array([b['tick'] for b in bars])
    result = {}
    for bar, it in groupby(
        range(len(gs)), key=lambda j: starts.searchsorted(gs[j][0]['tick'], 'right') - 1
    ):
        ids = list(it)
        if len(ids) < 7 or sum(len(gs[j]) == 1 for j in ids) < len(ids) * 0.5:
            continue
        ticks = [gs[j][0]['tick'] for j in ids]
        step = Counter(np.diff(ticks)).most_common(1)[0][0]
        grid = {
            (gs[j][0]['tick'] - ticks[0]) // step: j
            for j in ids
            if (gs[j][0]['tick'] - ticks[0]) % step == 0
        }
        if len(grid) < len(ids) * 0.85:
            continue
        singles = {k: gs[j][0]['midi'] for k, j in grid.items() if len(gs[j]) == 1}
        pitches = {k: {n['midi'] for n in gs[j]} for k, j in grid.items()}
        best = 0
        for period in range(2, len(ids) // 2 + 1):
            pairs = [
                int(bool(m & pitches[k - period]))
                for k, m in pitches.items()
                if k - period in pitches
            ]
            merit = sum(pairs) - 0.5 * (len(pairs) - sum(pairs))
            if merit > best:
                best, lag = merit, period
        if best < 4:
            continue
        for k, j in grid.items():
            if len(gs[j]) < 2 or any(set(n['techniques']) - {'letRing'} for n in gs[j]):
                continue
            peers = [m for h, m in singles.items() if (k - h) % lag == 0]
            if len(peers) < 2:
                continue
            target, count = Counter(peers).most_common(1)[0]
            if count < 0.75 * len(peers) or any(
                target not in m for h, m in pitches.items() if (k - h) % lag == 0 and k != h
            ):
                continue
            keep = [(n['string'], n['fret'], target) for n in gs[j] if n['midi'] == target]
            if len(keep) != 1:
                continue
            if any(
                sal[j, 1, n['midi'] - 35] > 0.35
                for n in gs[j]
                if n['midi'] != target and 35 <= n['midi'] < 85
            ):
                continue
            result[j] = keep
    return result


def ringing(gs, sal, tune, audio):
    levels = features(audio, [g[0]['start'] for g in gs])
    proposals = {}
    choices = pedal(gs, sal, tune)
    for j, g in enumerate(gs):
        low = power(g)
        if low is None or any(n['techniques'] for n in g):
            continue
        near = [
            k
            for k in range(max(0, j - 10), min(len(gs), j + 11))
            if abs(gs[k][0]['start'] - g[0]['start']) <= 4
            and power(gs[k]) is not None
            and not gs[k][0]['techniques']
        ]
        if len(near) < 5 or len({power(gs[k]) for k in near}) < 2:
            continue
        if np.median(levels[near, 4]) < np.median(levels[:, 4]) - 3:
            continue
        top = min(n['string'] for n in g)
        for s in sorted(choices, reverse=True):
            if not 1 <= top - s <= 2:
                continue
            if sum(level > 0.1 for _, level, _, _ in choices[s]) < 3:
                continue
            midi = tune[6 - s]
            if midi < low + 7:
                continue
            span = [k for k in near if min(n['string'] for n in gs[k]) == s + 1]
            if len(span) < 2:
                continue
            level, growth = sal[near, :, midi - 35].mean(0)
            if level < 0.12 or growth < 0.04:
                continue
            if sal[j, 0, midi - 35] < 0.05 and level < 0.22:
                continue
            shape = [(n['string'], n['fret'], n['midi']) for n in g]
            grip = g[0].get('rhythmGrip')
            if top - s == 2:
                if not grip:
                    continue
                f = grip[6 - (s + 1)]
                middle = tune[6 - (s + 1)] + f
                if f < 0 or not 35 <= middle < 85 or sal[near, 0, middle - 35].mean() < 0.07:
                    continue
                shape.append((s + 1, f, middle))
            shape.append((s, 0, midi))
            fingering = {a: b for a, b, m in shape}
            if hand(tuple(fingering.get(a, -1) for a in range(6, 0, -1))):
                proposals[j] = shape
                break
    return proposals


def review(score, index, audio):
    if not score.get('clock') or not np.any(audio):
        return 0
    track = score['tracks'][index]
    gs = [list(rows) for _, rows in groupby(track['notes'], key=lambda n: n['tick'])]
    if not gs:
        return 0
    setup = track['setup']
    tune = [m + setup['capo'] for m in setup['tuning']]
    if len(tune) != 6 or min(tune) < 35 or max(tune) > 78:
        return 0
    bars = score['clock']['bars']
    sal = spectra(audio, [g[0]['start'] for g in gs])
    proposals = open_grips(gs, sal, tune, bars, audio)
    proposals.update(ringing(gs, sal, tune, audio))
    proposals.update(repeated_picks(gs, bars, sal))
    return apply_grips(score, index, gs, proposals)
