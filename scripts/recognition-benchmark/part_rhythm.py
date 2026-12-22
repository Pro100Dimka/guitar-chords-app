"""Separate onset maps before assigning strings to repeated guitar strokes."""

from collections import Counter, defaultdict
from copy import deepcopy

import numpy as np
from fretboard import RATE
from notation import written_bars
from phrase_evidence import playable
from score import validate


def timeline(clock):
    bars = clock['bars']
    beats = [b for bar in bars for b in bar['beats'][:-1]] + [bars[-1]['beats'][-1]]
    return np.interp(np.arange((len(beats) - 1) * 4) / 4, np.arange(len(beats)), beats)


def attacks(stereo, times):
    # Positive spectral change in mid and side. Max over adjacent bins tolerates pitch drift.
    out = np.zeros((len(times), 2, 3))
    window = np.hanning(640)
    for j, t in enumerate(times):
        k = round(t * RATE)
        if k < 1280 or k + 1280 > len(stereo):
            continue
        block = stereo[k - 1280 : k + 1280]
        y = np.stack([block.mean(1), (block[:, 0] - block[:, 1]) * 0.5])
        a = np.sqrt(abs(np.fft.rfft(y.reshape(2, 4, 640) * window)))
        pre = a[:, :2].max(1)
        floor = np.maximum.reduce([pre, np.roll(pre, 1, axis=1), np.roll(pre, -1, axis=1)])
        change = np.maximum(0, a[:, 2:].max(1) - floor)
        for col, (lo, hi) in enumerate(((3, 20), (20, 80), (80, 240))):
            out[j, :, col] = change[:, lo:hi].mean(1)
    return out.reshape(len(times), -1)


def rhythms(score, stereo):
    clock = score['clock']
    step = clock['pulseTicks'] // 4
    times = timeline(clock)
    if not len(times):
        return [{} for _ in score['tracks']]
    features = attacks(stereo, times)
    features /= np.maximum(np.quantile(features, 0.75, axis=0), 1e-6)
    anchors = [
        {
            n['tick'] // step
            for n in tr['notes']
            if n['tick'] % step == 0 and n['tick'] // step < len(times)
        }
        for tr in score['tracks']
    ]
    maps = []
    for idx, on in enumerate(anchors):
        solo = on - set().union(*(s for j, s in enumerate(anchors) if j != idx))
        support = solo if len(solo) >= 8 else on
        if not support:
            maps.append({})
            continue
        profile = np.median(features[sorted(support)], axis=0)
        strength = features @ profile
        strength /= max(1e-6, np.median(strength[sorted(support)]))
        # Estimate a repetition interval from anchor times alone, per part.
        period = max(
            (d for d in range(4, 65) if d % 4 == 0),
            key=lambda d: (
                sum(j + d in on for j in on)
                / max(1, len(on) - sum(j + d >= len(times) for j in on))
            ),
        )
        pulses = {}
        for j, t in enumerate(times):
            neighbors = [j + k * period for k in (-2, -1, 1, 2) if 0 <= j + k * period < len(times)]
            votes = sum(k in on for k in neighbors)
            if j in on or (
                votes >= 2
                and strength[j] >= 0.5
                and any(j - k in on for k in range(1, 5))
                and any(j + k in on for k in range(1, 5))
            ):
                pulses[j * step] = (float(t), strength[j], votes, period * step)
        maps.append(pulses)
    return maps


def fill_pluck(groups, t, at, period, obs, onsets, pulse):
    adjacent = [groups.get(t + offset * period, []) for offset in [-2, -1, 1, 2]]
    votes = Counter((h[0]['midi'], h[0]['string'], h[0]['fret']) for h in adjacent if len(h) == 1)
    if not votes:
        return False
    (m, s, f), count = votes.most_common(1)[0]
    if count < 2 or not 21 <= m <= 108 or (m not in obs and onsets[m - 21] < 0.35):
        return False
    if any(len(h) > 1 for u, h in groups.items() if abs(t - u) <= pulse):
        return False
    future = [u for u in groups if u > t]
    if not future:
        return False
    length = min(pulse, min(future) - t)
    end = min([n['start'] for u, h in groups.items() if u > t for n in h] + [at + 0.4])
    if (
        length % 20
        or end - at < 0.06
        or any(
            n['string'] == s
            and (
                n['tick'] < t + length
                and n['tick'] + n['ticks'] > t
                or n['start'] < end
                and n['end'] > at
            )
            for h in groups.values()
            for n in h
        )
    ):
        return False
    note = {
        'tick': t,
        'ticks': length,
        'midi': m,
        'string': s,
        'fret': f,
        'techniques': [],
        'start': at,
        'end': end,
        'physicalSeconds': end - at,
        'strength': 0.6,
        'kind': 'single',
    }
    if not playable(groups, [], [note], [note]):
        return False
    groups[t] = [note]
    return True


def shape(h):
    return tuple(sorted((n['string'], n['fret'], n['midi']) for n in h))


def fit(group, phrase, observed, accent):
    """Choose a nearby playable grip, allowing a shorter sweep over its strings."""
    original = shape(group)
    pitches = {m for s, f, m in original}
    votes = Counter(shape(h) for h in phrase)

    def value(grip):
        ms = {m for s, f, m in grip}
        frets = [f for s, f, m in grip if f]
        span = max(frets, default=0) - min(frets, default=0)
        matches = sum(count for other, count in votes.items() if set(other) <= set(grip))
        common = sum(len(ms & {m for s, f, m in h}) * count for h, count in votes.items())
        return (
            len(ms & pitches)
            - 0.5 * len(ms ^ pitches)
            - (0.5 if accent else 1.5) * len(grip)
            + len(ms & observed)
            + min(8, 3 * votes[grip] + 0.25 * matches)
            + 0.25 * common / len(phrase)
            - 0.5 * span
            - 0.5 * (grip[-1][0] - grip[0][0] + 1 - len(grip))
        )

    options = [original]
    for grip in votes:
        if not 2 <= len(grip) <= 5 or len(pitches & {m for s, f, m in grip}) < 2:
            continue
        if len(grip) > len(group) and not accent:
            continue
        if not pitches & observed and len(grip) > len(group):
            continue
        if abs(len(grip) - len(group)) > 1:
            continue
        if len({m % 12 for s, f, m in grip}) > 3:
            continue
        options.append(grip)
    return max(options, key=value)


def revise_track(tr, pulses, pulse, pr, gaps, others):
    groups = defaultdict(list)
    for n in tr['notes']:
        groups[n['tick']].append(n)
    # Never let a newly arranged chord vote for itself in later beats.
    source = dict(groups)
    changes = Counter()
    for t, (at, level, votes, period) in pulses.items():
        if t in tr.get('deadStrokes', []):
            continue
        obs = {int(m) for m in pr[abs(pr[:, 0] - at) < 0.06, 1] if (t, m) not in others}
        if t not in source:
            frame = round(at * 100)
            onsets = gaps[max(0, frame - 5) : frame + 6].max(axis=0, initial=0)
            if fill_pluck(groups, t, at, period, obs, onsets, pulse):
                changes['pluck'] += 1
            continue
        current = source[t]
        if len(current) < 2 or any(set(n['techniques']) - {'letRing'} for n in current):
            continue
        near = [h for u, h in source.items() if abs(u - t) <= 2 * pulse and len(h) >= 2]
        if len(near) < 3:
            continue
        near = [h for h in near if len({n['midi'] for n in current} & {n['midi'] for n in h}) >= 2]
        if not near:
            continue
        chosen = fit(current, near, obs, level >= 1)
        if chosen == shape(current):
            continue
        start = min(n['start'] for n in current)
        end = min(n['end'] for n in current)
        length = min(n['ticks'] for n in current)
        strings = {s for s, f, m in chosen}
        if any(
            n['string'] in strings
            and (
                n['tick'] < t + length
                and n['tick'] + n['ticks'] > t
                or n['start'] < end
                and n['end'] > start
            )
            for u, h in groups.items()
            if u != t
            for n in h
        ):
            continue
        new = [
            {
                'tick': t,
                'ticks': length,
                'midi': m,
                'string': s,
                'fret': f,
                'techniques': [],
                'start': start,
                'end': end,
                'physicalSeconds': end - start,
                'strength': 0.7,
                'kind': 'simultaneous',
                'arranged': True,
            }
            for s, f, m in chosen
        ]
        if playable(groups, current, new, current + new):
            groups[t] = new
            changes['grip'] += 1
    tr['notes'] = [n for t in sorted(groups) for n in groups[t]]
    return changes


def review(score, stereo, pr, gaps):
    if (
        not score.get('clock')
        or not score['clock'].get('bars')
        or not score['clock'].get('pulseTicks')
        or score['clock']['pulseTicks'] % 4
        or not len(pr)
        or stereo is None
    ):
        return {}
    pr = np.asarray(pr)
    trial = deepcopy(score)
    maps = rhythms(trial, stereo)
    changes = Counter()
    for tr, grid in zip(trial['tracks'], maps):
        others = {
            (n['tick'], n['midi'])
            for track in trial['tracks']
            if track is not tr
            for n in track['notes']
        }
        changes.update(revise_track(tr, grid, trial['clock']['pulseTicks'], pr, gaps, others))
        tr['bars'] = written_bars(tr['notes'], trial['clock']['bars'])
    try:
        validate(trial)
    except ValueError as error:
        print(f'Аранжировка отклонена: {error}', flush=True)
        return {}
    score.update(trial)
    return changes
