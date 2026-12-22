"""Recheck sustained accompaniment after stereo voices have been separated."""

from itertools import groupby, pairwise

import numpy as np
from fretboard import RATE
from notation import written_bars
from outer_voices import spectra
from score import validate


def sustained(audio, start, stop, pitches):
    if (
        start < 0
        or stop > len(audio) / RATE
        or stop - start < 0.35
        or not all(35 <= m < 85 for m in pitches)
    ):
        return False
    times = np.linspace(start + 0.09, stop - 0.09, max(3, round((stop - start) / 0.12)))
    levels = np.array(
        [np.std(audio[round((t - 0.06) * RATE) : round((t + 0.06) * RATE)]) for t in times]
    )
    if not np.isfinite(levels).all() or levels.min() < max(1e-5, levels.max() * 0.13):
        return False
    sal = spectra(audio, times)[:, 0]
    # Allow a higher partial of an existing string to carry the decay.
    support = np.stack(
        [np.maximum(sal[:, m - 35], sal[:, m + 12 - 35] if m + 12 < 85 else 0) for m in pitches],
        axis=1,
    )
    return np.mean(np.sum(support > 0.08, axis=1) >= 2) >= 0.6


def review(v, index, audio):
    tr = v['tracks'][index]
    gs = [list(g) for _, g in groupby(tr['notes'], key=lambda n: n['tick'])]
    changes = 0
    for g, h in pairwise(gs):
        first = g[0]
        if len(g) < 2 or not first.get('arranged') or any(n['techniques'] for n in g):
            continue
        ticks = h[0]['tick'] - first['tick']
        stop = min(n['start'] for n in h)
        if ticks <= max(n['ticks'] for n in g) or stop <= max(n['end'] for n in g):
            continue
        if any(first['tick'] < t < h[0]['tick'] for t in tr.get('deadStrokes', ())):
            continue
        pitches = [n['midi'] for n in g]
        if not sustained(audio, first['start'], stop, pitches):
            continue
        for n in g:
            n['ticks'] = ticks
        changes += 1
    if changes:
        tr['notes'] = [n for g in gs for n in g]
        tr['bars'] = written_bars(tr['notes'], v['clock']['bars'])
        validate(v)
    return changes
