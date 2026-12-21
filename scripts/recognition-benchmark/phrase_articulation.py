"""Articulation and voice leading for the desktop arrangement experiment."""

from itertools import permutations

import numpy as np
from chord_study import TRIADS, TUNING


def palm_mutes(audio, rate, attacks):
    """Look for recurring dark, decaying strokes, independent of stem gain."""
    times = np.asarray(attacks)
    audio = np.asarray(audio).reshape(len(audio), -1)
    features = np.zeros((len(times), 2))
    valid = np.zeros(len(times), bool)
    for i, (start, end) in enumerate(zip(times, np.r_[times[1:], len(audio) / rate])):
        x = audio[round(rate * start) : round(rate * min(end, start + 0.22))]
        if len(x) < 0.075 * rate or not np.any(x):
            continue
        length = len(x) // 3
        power = np.abs(np.fft.rfft(x * np.hanning(len(x))[:, None], axis=0)) ** 2
        freq = np.fft.rfftfreq(len(x), 1 / rate)
        low = power[(freq >= 65) & (freq < 300)].sum()
        high = power[(freq >= 650) & (freq < 5000)].sum()
        early, late = np.mean(x[:length] ** 2), np.mean(x[-length:] ** 2)
        if min(low, high, early) > 0:
            features[i] = 10 * np.log10([low / high, early / max(late, early * 1e-8)])
            valid[i] = True
    result = np.zeros(len(times), bool)
    if not valid.any():
        return result
    dark, decay = features.T
    floor = np.clip(np.percentile(dark[valid], 25) + 5, -4, 2)
    for i, t in enumerate(times):
        near = valid & (np.abs(times - t) <= 0.55)
        if valid[i] and near.sum() >= 3:
            result[i] = (
                np.median(dark[near]) > floor
                and np.median(decay[near]) > 1
                and dark[i] > floor - 4
                and decay[i] > -1
            )
    # A clipped final attack cannot supply its own decay measurement.
    if (
        len(times) >= 3
        and len(audio) / rate - times[-1] < 0.075
        and result[-3:-1].all()
        and times[-1] - times[-2] < 0.55
        and np.any(audio[round(times[-1] * rate) :])
    ):
        result[-1] = True
    return result


def upper_shapes(chords):
    """Choose compact triads across a phrase on strings 3, 2, 1."""
    tuning = np.array(TUNING[-3:])
    paths = {None: (0, [])}
    for name in chords:
        options = {}
        for tones in permutations(TRIADS[name]):
            frets = (tones - tuning) % 12
            if np.ptp(frets) > 4:
                continue

            def cost(prev, frets=frets):
                if prev is None:
                    return 0
                steps = np.abs(frets - prev)
                return steps.sum() + steps.max() + 0.5 * np.count_nonzero(steps)

            score, path = min(
                ((score + cost(prev), path) for prev, (score, path) in paths.items()),
                key=lambda pair: pair[0],
            )
            shape = [(3 - i, int(f), int(f + tuning[i])) for i, f in enumerate(frets)]
            options[tuple(frets)] = (
                score + 0.1 * frets.mean() + 0.2 * np.ptp(frets),
                path + [shape],
            )
        paths = options
    return min(paths.values(), key=lambda pair: pair[0])[1]
