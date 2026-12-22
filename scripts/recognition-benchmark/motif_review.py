"""Offline review of a recurring fingerpicked part against the vocal stem."""

from collections import Counter, defaultdict
from copy import deepcopy

import numpy as np
from fretboard import RATE
from notation import written_bars
from phrase_evidence import playable
from score import validate


def evidence(audio, vocals, positions, pitches):
    # Magnitude of the new partial above a local spectral floor with a soft vocal mask.
    if not len(pitches):
        return np.zeros((len(positions), 0))
    width = 1600
    win = np.hanning(width)
    bins = np.rint(
        (440 * 2 ** ((np.array(pitches) - 69) / 12))[:, None] * np.arange(1, 6) * 8192 / RATE
    ).astype(int)
    if bins.max() + 8 >= 4096 or bins.min() < 8:
        return np.zeros((len(positions), len(pitches)))
    results = np.zeros((len(positions), len(pitches)))
    for j, t in enumerate(positions):
        k = round(t * RATE)
        if k < width or k + width > min(len(audio), len(vocals)):
            continue
        samples = np.stack((audio[k - width : k + width], vocals[k - width : k + width]))
        g, v = np.abs(np.fft.rfft(samples.reshape(2, 2, width) * win, 8192))
        masked = g * g / (g + v + 1e-8)
        y = np.maximum(0, masked[1] - masked[0])
        peak = np.maximum.reduce([y[bins + j] for j in (-1, 0, 1)])
        bg = (y[bins + 8] + y[bins - 8]) / 2
        results[j] = np.sqrt(np.maximum(0, peak - bg)).sum(axis=1)
    return results


def recovery(v, g, voice):
    from recurring_layer import find_figure

    tr = v['tracks'][0]
    ns = tr['notes']
    P = v['ppq']
    B = v['clock']['bars']
    beats = [b for bar in B for b in bar['beats'][:-1]] + [B[-1]['beats'][-1]]
    found = find_figure(ns, P, 12 * (len(beats) - 1))
    if not found or v['clock'].get('pulseTicks') != P:
        return {}
    d, s, fig = found
    step = int(np.gcd.reduce([d] + [u for u, m in fig]))
    if s % step or (P * step) % 12 or d // step > 48:
        return {}
    ticks = P * step // 12
    D = d // step
    pattern = {(u - s) // step % D: m for u, m in fig}
    times = np.interp(
        np.arange((len(beats) - 1) * 12 // step) * step / 12, np.arange(len(beats)), beats
    )
    ms = sorted(set(pattern.values()))
    energy = evidence(g, voice, times, ms)
    strength = energy / (np.median(energy, axis=0) + 1e-6)
    results = []
    for j in range(0, len(times) - D + 1, D):
        block = strength[j : j + D]
        probs = block / (block.mean(axis=0) + 0.2)
        votes = np.array(
            [
                np.mean([min(4, probs[(u + ph) % D, ms.index(m)]) for u, m in pattern.items()])
                for ph in range(D)
            ]
        )
        phase = int(votes.argmax())
        results.append((j, phase, votes[phase], probs))
    plans = {}
    for j, phase, c, probs in results:
        if c < 1.3 or not any(
            0 < abs(k - j) <= D and p == phase and score > 1.3 for k, p, score, _ in results
        ):
            continue
        for u, m in pattern.items():
            idx = (u + phase) % D
            t = (idx + j) * ticks
            plans[t] = (m, probs[idx, ms.index(m)], times[idx + j], ticks)
    return plans


def correct_picking(v, g, voice):
    tr = v['tracks'][0]
    plans = recovery(v, g, voice)
    groups = defaultdict(list)
    positions = defaultdict(Counter)
    for n in tr['notes']:
        groups[n['tick']].append(n)
        positions[n['midi']][n['string'], n['fret']] += 1
    occupied = {(n['tick'], n['midi']) for n in v['tracks'][1]['notes']}
    changes = Counter()
    for t, (m, ratio, at, step) in sorted(plans.items()):
        current = groups.get(t, [])
        if t in tr.get('deadStrokes', []):
            continue
        if any(set(n['techniques']) - {'letRing'} for n in current):
            continue
        if current:
            pitches = [n['midi'] for n in current] + [m]
            levels = evidence(g, voice, [at], pitches)[0]
            if max(levels[:-1]) > levels[-1] * 1.5:
                continue
        same = [n for n in current if n['midi'] == m]
        if same:
            if len(current) > 1 and ratio > 1:
                groups[t] = same[:1]
                groups[t][0]['kind'] = 'single'
                changes['narrow'] += 1
            continue
        if ratio < 1 or (t, m) in occupied:
            continue
        s, f = positions[m].most_common(1)[0][0]
        if any(
            n['string'] == s
            and (n['tick'] < t < n['tick'] + n['ticks'] or n['start'] < at < n['end'])
            for h in groups.values()
            for n in h
        ):
            continue
        if current and ratio < 1.5:
            continue
        length = min([step * 2] + [u - t for u in groups if t < u < t + step * 2])
        if (
            length <= 0
            or length % 20
            or any(n['tick'] < t and n['start'] >= at for h in groups.values() for n in h)
        ):
            continue
        end = min(
            [v['duration'], at + 0.4]
            + [n['start'] for h in groups.values() for n in h if n['tick'] > t and n['string'] == s]
        )
        if end <= at:
            continue
        new = [
            {
                'midi': m,
                'string': s,
                'fret': f,
                'start': at,
                'end': end,
                'physicalSeconds': end - at,
                'tick': t,
                'ticks': length,
                'kind': 'single',
                'strength': 0.65,
                'techniques': [],
            }
        ]
        if not playable(groups, current, new, new):
            continue
        groups[t] = new
        changes['new' if not current else 'replace'] += 1
    for t, u in zip(sorted(groups), sorted(groups)[1:]):
        if (
            t in plans
            and (u - t) % 20 == 0
            and not set(groups[t][0]['techniques']) - {'letRing'}
            and len(groups[t]) == 1
            and groups[t][0]['midi'] == plans[t][0]
            and u - t <= 2 * plans[t][3]
        ):
            groups[t][0]['ticks'] = u - t
    tr['notes'] = [n for t in sorted(groups) for n in groups[t]]
    return changes


def leakage(g, v, notes):
    # Three successive windows, four partials, compare energy of the two stems.
    window = np.hanning(1280)
    result = []
    for n in notes:
        st = max(0, round(n['start'] * RATE) - 320)
        if st + 2560 > min(len(g), len(v)):
            result.append((0, 0))
            continue
        blocks = np.stack(
            [
                np.lib.stride_tricks.sliding_window_view(x[st : st + 2560], 1280)[::640]
                for x in (g, v)
            ]
        )
        hz = 440 * 2 ** ((n['midi'] - 69) / 12) * np.arange(1, 5)
        bins = np.rint(hz * 4096 / RATE).astype(int)
        if bins[-1] >= 2048:
            result.append((0, 0))
            continue
        a, b = np.fft.rfft(blocks * window, 4096)[:, :, bins]
        ga, va = np.linalg.norm(a, axis=0), np.linalg.norm(b, axis=0)
        result.append((sum(va > ga * 3), np.linalg.norm(b) / (np.linalg.norm(a) + 1e-10)))
    return np.array(result)


def guard(v, pr, a, g, voice, split):
    count = 0
    for tr in v['tracks'] if split else v['tracks'][:1]:
        ns = [n for n in tr['notes'] if n.get('arranged') and not n['techniques']]
        if not ns:
            continue
        z = leakage(g, voice, ns)
        remove = []
        for n, (parts, ratio) in zip(ns, z):
            k = round(n['start'] * 100)
            m = n['midi']
            if not 21 <= m <= 108:
                continue
            if any(
                o is not n and abs(o['start'] - n['start']) < 1 and o['midi'] == m
                for o in tr['notes']
            ):
                continue
            if (
                parts >= 3
                and ratio > 3
                and a[max(0, k - 5) : k + 6, m - 21].max(initial=0) < 0.3
                and not np.any((abs(pr[:, 0] - n['start']) < 0.055) & (pr[:, 1] == m))
            ):
                remove.append(n)
        inactive = {id(n) for n in remove}
        sizes = Counter(n['tick'] for n in tr['notes'] if id(n) not in inactive)
        if split and tr is v['tracks'][1]:
            inactive = {id(n) for n in remove if sizes[n['tick']] != 1}
        count += len(inactive)
        tr['notes'] = [n for n in tr['notes'] if id(n) not in inactive]
    return count


def sweep_candidates(v, pr, strums):
    P = v['ppq']
    step = P // 2
    B = v['clock']['bars']
    beats = [b for bar in B for b in bar['beats'][:-1]] + [B[-1]['beats'][-1]]
    tr = v['tracks'][1]
    gt = defaultdict(list)
    for n in tr['notes']:
        gt[n['tick']].append(n)

    occupied = {(n['tick'], n['midi']) for n in v['tracks'][0]['notes']}
    if not gt or P != v['clock'].get('pulseTicks') or P % 40:
        return
    for t in range(min(gt), max(gt), step):
        if t in tr.get('deadStrokes', []):
            continue
        if t in gt:
            continue
        if not (
            any(t - j * step in gt for j in [1, 2]) and any(t + j * step in gt for j in [1, 2])
        ):
            continue
        at = np.interp(t / P, np.arange(len(beats)), beats)
        if any(abs(n['start'] - at) < 0.09 for n in tr['notes']):
            continue
        j = round(at * 100)
        sw = strums[max(0, j - 5) : j + 6, :2].max(initial=0)
        obs = set(map(int, pr[abs(pr[:, 0] - at) < 0.06, 1]))
        if sw < 0.35 or len(obs) < 3:
            continue
        yield t, at, obs - {m for m in obs if (t, m) in occupied}


def restore(v, pr, strums):
    tr = v['tracks'][1]
    groups = defaultdict(list)
    for n in tr['notes']:
        groups[n['tick']].append(n)
    P = v['ppq']
    todo = list(sweep_candidates(v, pr, strums))
    if not todo:
        return 0
    count = 0
    for t, at, obs in todo:
        near = [h for u, h in groups.items() if abs(t - u) <= P * 2]
        votes = Counter(n['midi'] for h in near for n in h)
        options = []
        for h in near:
            pool = [n for n in h if n['midi'] in obs and not set(n['techniques']) - {'letRing'}]
            if len(pool) >= 2:
                options.append((len(pool), sum(votes[n['midi']] for n in pool), pool))
        if not options:
            continue
        chosen = max(options, key=lambda a: a[:2])[2]
        stops = [min(n['start'] for n in h) for u, h in groups.items() if u > t]
        if not stops:
            continue
        end = min(min(stops), at + 0.3)
        if end - at < 0.07:
            continue
        length = min([P // 2] + [u - t for u in groups if u > t])
        cuts = []
        new = []
        for n in chosen:
            colliding = [
                o
                for h in groups.values()
                for o in h
                if o['string'] == n['string']
                and (o['tick'] < t < o['tick'] + o['ticks'] or o['start'] < at < o['end'])
            ]
            if any(o['tick'] >= t or set(o['techniques']) - {'letRing'} for o in colliding):
                continue
            cuts.extend(colliding)
            new.append(
                {
                    'string': n['string'],
                    'midi': n['midi'],
                    'fret': n['fret'],
                    'start': at,
                    'end': end,
                    'physicalSeconds': end - at,
                    'tick': t,
                    'ticks': length,
                    'kind': 'strum',
                    'techniques': [],
                    'strength': 0.6,
                }
            )
        if any(o['start'] >= at or o['tick'] >= t for o in cuts):
            continue
        if len(new) < 2 or not playable(groups, [], new, new):
            continue
        for n in cuts:
            n['ticks'] = min(n['ticks'], t - n['tick'])
            n['end'] = min(n['end'], at)
            n['physicalSeconds'] = n['end'] - n['start']
        groups[t] = new
        count += 1
    tr['notes'] = [n for t in sorted(groups) for n in groups[t]]
    return count


def review(score, guitar, vocals, predictions, gaps, split, *, sweeps=None):
    if (
        vocals is None
        or abs(len(guitar) - len(vocals)) > 2
        or not len(predictions)
        or not score.get('clock')
    ):
        return {}
    trial = deepcopy(score)
    changes = Counter()
    changes['vocal'] = guard(trial, np.asarray(predictions), gaps, guitar, vocals, split)
    if split and len(trial['tracks']) == 2:
        changes.update(correct_picking(trial, guitar, vocals))
        if sweeps is not None:
            changes['strokes'] = restore(trial, np.asarray(predictions), sweeps)
    try:
        for tr in trial['tracks']:
            tr['bars'] = written_bars(tr['notes'], trial['clock']['bars'])
        validate(trial)
    except ValueError as error:
        print(f'Оставлена исходная аппликатура: {error}', flush=True)
        return {}
    score.update(trial)
    return dict(changes)
