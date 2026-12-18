"""Full grips for the rhythm part in the desktop arrangement."""

from collections import defaultdict

import numpy as np
from fretboard import RATE, STANDARD, hand
from notation import written_bars
from rhythm_edition import chroma, shapes
from score import validate


def sequence(groups, guitar, bass, chords, pulse):
    labels = np.arange(24)
    roots = labels % 12
    thirds = (roots + np.where(labels < 12, 4, 3)) % 12
    fifths = (roots + 7) % 12
    scores_by_hit = []
    penalties = []
    for h in groups:
        t = min(n['start'] for n in h)
        frame = round(t * 100)
        net = chords[max(0, frame - 5) : frame + 7].max(axis=0, initial=0)
        b = chroma(bass, t, 27, 51) if bass is not None else np.zeros(12)
        low = chroma(guitar, t, 39, 53)
        k = round(t * RATE)

        def level(signal, k=k):
            if signal is None or len(signal) <= k:
                return 0.0
            return float(np.linalg.norm(signal[k : k + 3200]))

        # A normalized bass spectrum alone would boost bleed during bass rests.
        reliability = min(1.0, level(bass) / (level(guitar) * 0.25 + 1e-7))
        g = chroma(guitar, t, 39, 76)
        heard = np.zeros(12)
        for n in h:
            heard[n['midi'] % 12] = 1
        evidence = 0.8 * heard + g
        scores = (
            (2.4 * reliability * b[roots] + (3.0 - 2.25 * reliability) * low[roots])
            + evidence[roots]
            + 0.75 * evidence[fifths]
            + 0.8 * evidence[thirds]
            + 1.2 * net
        )
        # Changing on a weak subdivision needs more evidence than on the beat.
        cost = 2.1 if h[0]['tick'] % pulse == 0 else 3
        scores_by_hit.append(scores)
        penalties.append(cost)
    return progression(scores_by_hit, penalties)


def progression(scores, penalties):
    """Require two consecutive strikes before another change in a continuous strum."""
    if not len(scores):
        return []
    states = len(scores[0])
    stable = np.asarray(scores[0])
    if len(scores) == 1:
        return [int(stable.argmax())]
    # An entry becomes stable on its second attack. Only stable states may switch.
    fresh = stable
    stable = np.full(states, -np.inf)
    history = []
    for row, cost in zip(scores[1:], penalties[1:], strict=True):
        source = int(stable.argmax())
        history.append((source, fresh > stable))
        fresh, stable = stable[source] - cost + row, np.maximum(stable, fresh) + row
    label = int(stable.argmax())
    entering = False
    chosen = [label]
    for previous, was_fresh in reversed(history):
        if entering:
            label = previous
            entering = False
        else:
            entering = bool(was_fresh[label])
        chosen.append(label)
    return chosen[::-1]


def review(v, guitar, bass, chords, split):
    clock = v.get('clock')
    if not clock or not clock.get('pulseTicks') or not v['tracks']:
        return 0
    if chords is None or chords.ndim != 2 or chords.shape[1] != 24:
        return 0
    index = int(split)
    if index >= len(v['tracks']):
        return 0
    tr = v['tracks'][index]
    setup = tr['setup']
    tuning = setup['tuning']
    shifts = {m - u + setup['capo'] for m, u in zip(tuning, STANDARD)}
    if len(tuning) != 6 or len(shifts) != 1:
        return 0
    shift = shifts.pop()
    grips = shapes()
    pulse = clock['pulseTicks']
    by_tick = defaultdict(list)
    for n in tr['notes']:
        by_tick[n['tick']].append(n)
    ticks = sorted(by_tick)
    dead = set(tr.get('deadStrokes', []))
    runs = []
    run = []
    for i, t in enumerate(ticks):
        h = by_tick[t]
        active = (
            t not in dead
            and len(h) >= 2
            and not any(
                set(n['techniques']) - {'letRing', 'hammerOn?', 'pullOff?', 'slide?', 'deadNote?'}
                for n in h
            )
        )
        if not active or (run and t - ticks[run[-1]] > pulse * 2):
            if run:
                runs.append(run)
            run = []
        if active:
            run.append(i)
    if run:
        runs.append(run)
    changed = 0
    # Keep mixed lead passages untouched unless the rhythm decoder marked the run.
    result = dict(by_tick)
    for run in runs:
        groups = [by_tick[ticks[i]] for i in run]
        if not split and (
            len(run) < 3 or sum(any('rhythmGrip' in n for n in h) for h in groups) < len(run) / 2
        ):
            continue
        labels = sequence(groups, guitar, bass, chords, pulse)
        for i, label in zip(run, labels, strict=True):
            t = ticks[i]
            h = by_tick[t]
            grip = grips[(label % 12 - shift) % 12, label >= 12]
            if not hand(grip) or max(grip) > 24 - setup['capo']:
                continue
            start = min(n['start'] for n in h)
            end = max(n['end'] for n in h)
            length = max(n['ticks'] for n in h)
            if i + 1 < len(ticks):
                nxt = ticks[i + 1]
                length = min(length, nxt - t)
                end = min(end, min(n['start'] for n in by_tick[nxt]))
            if end <= start:
                continue
            proposal = []
            for j, fret in enumerate(grip):
                if fret < 0:
                    continue
                proposal.append(
                    {
                        'string': 6 - j,
                        'fret': fret,
                        'midi': tuning[j] + setup['capo'] + fret,
                        'kind': 'strum',
                        'tick': t,
                        'ticks': length,
                        'start': start,
                        'end': end,
                        'physicalSeconds': end - start,
                        'strength': max(n.get('strength', 0.7) for n in h),
                        'techniques': [],
                        'arranged': True,
                        'rhythmGrip': grip,
                    }
                )
            result[t] = proposal
            changed += 1
    if not changed:
        return 0
    notes = [n for t in ticks for n in result[t]]
    track = {**tr, 'notes': notes, 'bars': written_bars(notes, clock['bars'])}
    parts = v['tracks'].copy()
    parts[index] = track
    try:
        validate({**v, 'tracks': parts})
    except ValueError as error:
        print(f'Сохранены прежние аккорды: {error}', flush=True)
        return 0
    v['tracks'] = parts
    return changed
