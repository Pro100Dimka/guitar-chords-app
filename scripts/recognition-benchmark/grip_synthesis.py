"""Compare a partial guitar grip with its re-synthesized alternatives."""

from collections import Counter, defaultdict
from functools import lru_cache
from itertools import combinations, pairwise

import numpy as np
from fretboard import RATE, hand, release
from joint_strums import chord_classes
from scipy.optimize import nnls
from string_sweep import apply_run

BLOCK = round(0.08 * RATE)
WINDOW = np.hanning(BLOCK)


def spectrum(samples):
    return (
        np.abs(np.fft.rfft(samples * WINDOW, n=2048, axis=-1))[..., :512]
        * (np.arange(512) + 1) ** 0.25
    )


@lru_cache(maxsize=96)
def pluck(midi):
    """Synthesize bright and mellow plucks with a faster decay of upper partials."""
    fundamental = 440 * 2 ** ((midi - 69) / 12)
    t = np.arange(2 * BLOCK) / RATE
    h = np.arange(1, 13)[:, None]
    frequencies = fundamental * h * np.sqrt(1 + 0.00008 * h**2)
    partials = np.sin(2 * np.pi * frequencies * t) * np.exp(-(2 + 0.65 * h) * t)
    partials *= np.minimum(t * 300, 1)
    # Moving the pick changes the relative strengths of harmonics. A single
    # colour can falsely attribute a bright bass overtone to a muted string.
    waves = np.stack([(partials * np.sin(np.pi * h * point) / h).sum(axis=0)
                      for point in (.08, .16, .24, .32, .40)] +
                     [(partials / h**slope).sum(axis=0) for slope in (0.65, 1.5)])
    bank = spectrum(waves.reshape(-1, 2, BLOCK)).transpose(1, 2, 0)
    return bank / np.linalg.norm(bank[0], axis=0)


def improvement(audio, t, sounding, candidate, focus):
    """Fit the attack, test the prediction on the next disjoint 80 ms."""
    center = round(t * RATE)
    if center < BLOCK or center + 2 * BLOCK > len(audio):
        return 0.0
    old, attack, tail = spectrum(audio[center - BLOCK : center + 2 * BLOCK].reshape(3, BLOCK))
    # The prior ringing spectrum is an extra source present in both models.
    history = old
    old = old / max(np.linalg.norm(old), 1e-9)
    bank = np.concatenate([*(pluck(m) for m in sounding), pluck(candidate)], axis=2)
    size = pluck(candidate).shape[2]
    previous = nnls(bank[0], history)[0][-size:].sum()
    base = np.concatenate([bank[:, :, :-size], np.stack([old, 0.85 * old])[:, :, None]], axis=2)
    bank = np.concatenate([bank, np.stack([old, 0.85 * old])[:, :, None]], axis=2)
    if np.linalg.norm(attack) < 1e-9:
        return 0.0
    gain = nnls(bank[0], attack)[0]
    if gain[-size-1:-1].sum() < max(1.1 * previous, 0.05 * np.linalg.norm(attack)):
        return 0.0
    baseline = nnls(base[0], attack)[0]
    # Measure error in the candidate's harmonic bands, so that a loud
    # string elsewhere in the spectrum cannot hide a soft upper voice.
    weight = pluck(focus)[1].max(axis=1)
    weight = 0.25 + 0.75 * np.minimum(1.0, weight / 0.015)
    error = np.linalg.norm((tail - base[1] @ baseline) * weight) ** 2
    trial = np.linalg.norm((tail - bank[1] @ gain) * weight) ** 2
    return float((error - trial) / max(error, 1e-10))


def contrast(audio, t, pitches, m):
    gain = improvement(audio, t, pitches, m, m)
    if gain <= 0:
        return 0.0
    # A broad spectral peak can also improve a fit one semitone away.
    alternatives = [
        improvement(audio, t, pitches, k, m) for k in (m - 1, m + 1) if k not in pitches
    ]
    return gain - max([0.0, *alternatives])


def complete_grip(notes, neighbours, setup, label, confidence):
    """Infer the held grip, keeping the current string assignments fixed."""
    present = {n['string']: n['midi'] for n in notes}
    pitches = set(present.values())
    if len(present) != len(notes) or len(pitches) != len(notes):
        return {}
    support = Counter(n['midi'] for g in neighbours for n in g)
    harmony = chord_classes(label)
    opened = [m + setup['capo'] for m in setup['tuning']]
    held = [-1] * 6
    for n in notes:
        held[6 - n['string']] = n['fret']
    # A missing inner string may not be audible in any one rendition.
    # Outer strings need direct support from another stroke.
    pool = []
    for s in range(1, 7):
        if s in present:
            continue
        inner = min(present) < s < max(present)
        for f in range(25 - setup['capo']):
            m = opened[6 - s] + f
            if m in pitches or m > 88:
                continue
            if not all((other - s) * (m - p) > 0 for other, p in present.items()):
                continue
            if m % 12 not in harmony and support[m] < 2:
                continue
            if not support[m] and not (inner and confidence >= 0.5):
                continue
            aligned = sum(any(n['string'] == s and n['midi'] == m for n in g) for g in neighbours)
            value = (
                (support[m] + aligned) / len(neighbours)
                + 0.5 * (m % 12 in harmony) * confidence
                + 0.25 * inner
            )
            pool.append((value, s, f, m))
    best, choice = 0.0, {}
    pool = sorted(pool, reverse=True)[:8]
    for size in range(1, min(6 - len(notes), len(pool)) + 1):
        for options in combinations(pool, size):
            if len({s for _, s, f, m in options}) != size:
                continue
            positions = {**present, **{s: m for _, s, f, m in options}}
            ordered = [positions[s] for s in sorted(positions, reverse=True)]
            if any(b <= a for a, b in pairwise(ordered)):
                continue
            shape = held.copy()
            for _, s, f, _ in options:
                shape[6 - s] = f
            fingers = hand(tuple(shape))
            if not fingers:
                continue
            stopped = [f for f in shape if f > 0]
            width = max(stopped) - min(stopped) if stopped else 0
            score = sum(v for v, *_ in options) - 0.06 * width - 0.05 * fingers[0]
            if score > best:
                best, choice = score, {m: (s, f) for _, s, f, m in options}
    return choice


def review(track, audio, frames, strokes, gaps, chords, duration):
    by_tick = defaultdict(list)
    for n in track['notes']:
        by_tick[n['tick']].append(n)
    batches = [by_tick[k] for k in sorted(by_tick)]
    times = np.array([np.median([n['start'] for n in g]) for g in batches])
    shapes = [{n['midi'] for n in g} for g in batches]
    setup = track['setup']
    for i, pitches in enumerate(shapes):
        if not 2 <= len(pitches) < 6 or len(batches[i]) != len(pitches):
            continue
        if i + 1 < len(times) and times[i + 1] - times[i] < 2 * BLOCK / RATE:
            continue
        t = times[i]
        j = round(t * 100)
        w = slice(max(j - 5, 0), j + 6)
        down, up, mute = strokes[w].max(0)
        if max(up, down) <= max(0.3, mute):
            continue
        labels = chords[w].max(0)
        label = int(labels.argmax())
        a, b = times.searchsorted([t - 2, t + 2])
        near = [
            by_tick[batches[k][0]['tick']]
            for k in range(a, b)
            if i != k and len(pitches & shapes[k]) >= 2
        ]
        if len(near) < 2:
            continue
        g = batches[i]
        grip = complete_grip(g, near, setup, label, float(labels[label]))
        if not grip:
            continue
        lo, hi = frames[:, 0].searchsorted([t - 0.045, t + 0.045])
        if hi <= lo:
            continue
        prob = gaps[w].max(0)
        options = []
        for m, (s, f) in grip.items():
            inner = min(pitches) < m < max(pitches)
            if not inner and min(abs(s - n['string']) for n in g) > 1:
                continue
            if any(m in shapes[k] and abs(times[k] - t) < 0.12 for k in range(a, b)):
                continue
            k = int(lo + frames[lo:hi, m + 68].argmax())
            ridge = frames[k : k + 7, m - 20]
            if frames[k, m + 68] < 0.25 or np.count_nonzero(ridge > 0.12) < 3:
                continue
            # A bass partial can also fit the octave or twelfth. Require
            # the independent GAPS onset head for those ambiguous pitches.
            if (m - 12 in pitches or m - 19 in pitches) and prob[m - 21] < 0.3:
                continue
            if not inner and prob[m - 21] < 0.2 and frames[k, m + 68] < 0.5:
                continue
            gain = contrast(audio, t, sorted(pitches), m)
            if gain < (0.015 if inner else 0.03):
                continue
            if not inner and prob[m - 21] < 0.2 and gain < 0.06:
                continue
            note = {
                'start': float(frames[k, 0]),
                'midi': m,
                'frame': k,
                'level': float(ridge.max()),
                'string': s,
                'fret': f,
                'techniques': [],
                'strength': float(prob[m - 21]),
                'kind': 'strum',
                'tick': g[0]['tick'],
                'ticks': min(n['ticks'] for n in g),
                'synthesisGain': gain,
            }
            note['end'] = note['ridgeEnd'] = min(duration, release(frames, note))
            options.append((gain, note))
        # Never cascade guesses within a single stroke. Re-articulation can
        # end only the previous occurrence of the same string and fret.
        for _, note in sorted(options, key=lambda pair: -pair[0]):
            prior = next(
                (
                    old
                    for h in reversed(batches[a:i])
                    for old in h
                    if old['string'] == note['string']
                ),
                None,
            )
            backup = None
            if prior and (
                prior['end'] > note['start'] or prior['tick'] + prior['ticks'] > note['tick']
            ):
                if (
                    prior['midi'] != note['midi']
                    or len(by_tick[prior['tick']]) < 2
                    or note['strength'] < 0.35
                    or set(prior['techniques']) - {'letRing'}
                    or note['start'] - prior['start'] < 0.12
                ):
                    continue
                backup = prior.copy()
                prior['end'] = min(prior['end'], note['start'])
                prior['physicalSeconds'] = prior['end'] - prior['start']
                prior['ticks'] = min(prior['ticks'], note['tick'] - prior['tick'])
            if apply_run(batches, i, i + 1, {i: [*g, note]}, setup, duration):
                if all(
                    (n['end'], n['ticks']) == (old['end'], old['ticks'])
                    for n, old in zip(batches[i], g)
                ):
                    break
                batches[i] = g
            if backup:
                prior.clear()
                prior.update(backup)
    track['notes'] = sorted((n for g in batches for n in g), key=lambda n: n['start'])


def review_score(score, guitars, heads, strokes, gaps, chords):
    from notation import written_bars
    from score import validate

    if not score['clock']:
        return score
    for track, audio, frames, s, g, c in zip(
        score['tracks'], guitars, heads, strokes, gaps, chords, strict=True
    ):
        review(track, audio, frames, s, g, c, score['duration'])
        track['bars'] = written_bars(track['notes'], score['clock']['bars'])
    validate(score)
    return score
