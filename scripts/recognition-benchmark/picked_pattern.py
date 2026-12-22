"""Carry a repeating picked figure through overlapping accompaniment in arrangement mode."""

from collections import Counter
from copy import deepcopy

import numpy as np
from motif_review import evidence
from notation import written_bars
from recurring_layer import find_figure
from score import validate


def similarity(frames, example):
    # Compare the envelope of each pitch, ignoring stationary energy.
    x = frames - frames.mean(axis=1, keepdims=True)
    y = example - example.mean(axis=0)
    return (x * y).sum(axis=(1, 2)) / (np.linalg.norm(x, axis=(1, 2)) * np.linalg.norm(y) + 1e-8)


def cycles(energy, template):
    size = len(template)
    if len(energy) < size * 3:
        return []
    frames = np.lib.stride_tricks.sliding_window_view(energy, size, axis=0).transpose(0, 2, 1)
    seed = similarity(frames, template)
    examples = []
    for j in np.argsort(-seed):
        if seed[j] < 0.45:
            break
        if all(abs(int(j) - u) >= size for u in examples):
            examples.append(int(j))
    if len(examples) < 2:
        return []
    score = similarity(frames, np.median(frames[examples], axis=0))
    # Compare each possible phase against the other phases in the same neighborhood.
    candidates = []
    for j, r in enumerate(score):
        if r < 0.25:
            continue
        region = score[max(0, j - size // 2) : j + size // 2 + 1]
        if r < max(region) or r < np.median(region) + 2 * np.std(region):
            continue
        if not any(
            0 <= k < len(score) and score[k] >= 0.25
            for k in (j - size, j + size, j - 2 * size, j + 2 * size)
        ):
            continue
        candidates.append(j)
    result = []
    for j in sorted(candidates, key=lambda u: -score[u]):
        if all(abs(j - u) >= size for u in result):
            result.append(j)
    # A covered weak cycle can be aligned from both neighbors, never from silence.
    for j in sorted(result):
        if (
            j + 2 * size in result
            and score[j + size] > 0.15
            and all(abs(j + size - k) >= size for k in result)
        ):
            result.append(j + size)
    return sorted(j for j in result if j - size in result or j + size in result)


def lock(score, guitar, vocals, *, confirmed=None):
    clock = score.get('clock')
    if vocals is None or abs(len(guitar) - len(vocals)) > 2:
        return {}
    if (
        len(score['tracks']) != 2
        or not clock
        or not clock.get('bars')
        or not clock.get('pulseTicks')
    ):
        return {}
    bars = clock['bars']
    P = clock['pulseTicks']
    beats = [b for bar in bars for b in bar['beats'][:-1]] + [bars[-1]['beats'][-1]]
    tr = score['tracks'][0]
    ns = tr['notes']
    found = find_figure(ns, P, 12 * (len(beats) - 1))
    if not found:
        return {}
    d, s, fig = found
    step = int(np.gcd.reduce([d] + [u for u, m in fig]))
    if s % step or P * step % 12 or (P * step // 12) % 20 or d // step > 48:
        return {}
    unit = P * step // 12
    size = d // step
    pattern = {(u - s) // step % size: m for u, m in fig}
    pos = np.interp(
        np.arange((len(beats) - 1) * 12 // step + 1) * step / 12, np.arange(len(beats)), beats
    )
    ms = sorted(set(pattern.values()))
    energy = evidence(guitar, vocals, pos[:-1], ms)
    energy /= np.quantile(energy, 0.75, axis=0) + 1e-6
    template = np.zeros((size, len(ms)))
    for u, m in pattern.items():
        template[u, ms.index(m)] = 1
    starts = cycles(energy, template)
    if not starts:
        return {}
    # Use a complete fingering from a sparse repetition, not unrelated string choices.
    rows = []
    for j in starts:
        group = [n for n in ns if j * unit <= n['tick'] < (j + size) * unit]
        notes = {n['tick'] // unit - j: n for n in group if not n['tick'] % unit}
        hits = sum(u in notes and notes[u]['midi'] == m for u, m in pattern.items())
        if hits == len(pattern) and len(group) == len(notes):
            rows.append(notes)
    if len(rows) < 2:
        return {}

    def cost(row):
        frets = [row[u]['fret'] for u in pattern if row[u]['fret']]
        return max(frets, default=0) + np.mean([row[u]['fret'] for u in pattern])

    model = min(rows, key=lambda row: (cost(row), -len(row)))
    variants = Counter(
        tuple(
            sorted((u, n['midi']) for u, n in row.items() if u not in pattern and n['midi'] in ms)
        )
        for row in rows
    )
    ornaments = [take for take, count in variants.items() if take and count >= 2]
    changes = Counter()
    spans = []
    original = deepcopy(tr)
    for j in starts:
        lo = j * unit
        hi = (j + size) * unit
        old = [n for n in tr['notes'] if lo <= n['tick'] < hi]
        # A held ending can begin inside the last repetition and ring for several bars.
        if old and old[-1] is tr['notes'][-1] and old[-1]['tick'] + old[-1]['ticks'] > hi:
            continue
        if not old and not any(lo <= n['tick'] < hi for n in score['tracks'][1]['notes']):
            continue
        if any(lo <= t < hi for t in tr.get('deadStrokes', [])) or any(
            set(n['techniques']) - {'letRing', 'pullOff?', 'hammerOn?'} for n in old
        ):
            continue
        # Optional ornaments must recur in clean takes and have a fresh attack.
        play = {u: model[u] for u in pattern}
        for take in ornaments:
            if any(u not in model or model[u]['midi'] != m for u, m in take):
                continue
            strengths = [energy[j + u, ms.index(m)] for u, m in take]
            if np.median(strengths) >= 1 and min(strengths) > 0.25:
                play.update({u: model[u] for u, m in take})
                break
        notes = []
        order = sorted(play)
        for u, w in zip(order, order[1:] + [size]):
            n = play[u]
            at = float(pos[j + u])
            end = float(pos[j + w])
            length = min((w - u) * unit, P)
            notes.append(
                {
                    'tick': (j + u) * unit,
                    'ticks': length,
                    'start': at,
                    'end': end,
                    'physicalSeconds': end - at,
                    'midi': n['midi'],
                    'string': n['string'],
                    'fret': n['fret'],
                    'strength': n['strength'],
                    'kind': 'single',
                    'techniques': [],
                    'arranged': True,
                }
            )
        before = [n for n in tr['notes'] if n['tick'] < lo]
        after = [n for n in tr['notes'] if n['tick'] >= hi]
        if after:
            notes[-1]['end'] = min(notes[-1]['end'], min(n['start'] for n in after))
            notes[-1]['physicalSeconds'] = notes[-1]['end'] - notes[-1]['start']
        if any(
            n['tick'] + n['ticks'] > lo or n['end'] > notes[0]['start']
            for n in before
            if n['string'] == notes[0]['string']
        ):
            continue
        tr['notes'] = before + notes + after
        spans.append((lo, hi))
        changes['cycles'] += 1
    if not changes:
        return {}
    try:
        tr['bars'] = written_bars(tr['notes'], bars)
        validate(score)
    except ValueError as err:
        print(f'Исходный перебор сохранён: {err}', flush=True)
        score['tracks'][0] = original
        return {}
    if confirmed is not None:
        confirmed.extend(spans)
    return dict(changes)
