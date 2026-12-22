"""Arrange sparse remnants between reliably detected arpeggios."""

import itertools
from bisect import bisect_right
from collections import defaultdict
from copy import deepcopy

import numpy as np
from notation import written_bars
from score import validate


def bridge(score, confirmed, *, rest=False):
    if not score.get('clock') or len(confirmed) < 2 or len(score['tracks']) != 2:
        return 0
    picking, backing = score['tracks']
    bars = score['clock']['bars']
    pulse = score['clock']['pulseTicks']
    beats = [b for bar in bars for b in bar['beats'][:-1]] + [bars[-1]['beats'][-1]]

    def seconds(t):
        return float(np.interp(t / pulse, np.arange(len(beats)), beats))

    chords = defaultdict(list)
    for n in backing['notes']:
        if n.get('rhythmGrip'):
            chords[n['tick']].append(n)
    ticks = sorted(t for t, h in chords.items() if len(h) >= 4)
    if not ticks:
        return 0
    track = deepcopy(picking)
    changed = 0
    for (start, lo), (hi, _) in itertools.pairwise(confirmed):
        period = lo - start
        if period <= 0 or hi - lo < period:
            continue
        rhythm = [n for n in picking['notes'] if start <= n['tick'] < lo]
        if len(rhythm) < 4:
            continue
        old = [n for n in picking['notes'] if lo <= n['tick'] < hi]
        if not old or any(lo <= t < hi for t in picking.get('deadStrokes', [])):
            continue
        if any(
            set(n['techniques']) - {'letRing', 'pullOff?', 'hammerOn?', 'deadNote?', 'slide?'}
            for n in old
        ):
            continue
        # Only replace fragmented passages with continuous rhythm accompaniment.
        strikes = [t for t in ticks if lo <= t < hi]
        if len(strikes) * pulse < hi - lo or len(old) * period > 0.75 * len(rhythm) * (hi - lo):
            continue
        if any(b - a > period for a, b in zip([lo] + strikes, strikes + [hi])):
            continue
        fresh = []
        if not rest:
            for base in range(lo, hi, period):
                for n in rhythm:
                    t = base + n['tick'] - start
                    if t >= hi:
                        break
                    j = bisect_right(ticks, t) - 1
                    if j < 0 or t - ticks[j] > 2 * pulse:
                        continue
                    grip = chords[ticks[j]]
                    # Preserve the picking hand's contour, following the bass of the new grip.
                    string = n['string']
                    tone = (
                        max(grip, key=lambda u: u['string'])
                        if string >= 4
                        else min(grip, key=lambda u: abs(u['string'] - string))
                    )
                    stop = min(hi, t + n['ticks'])
                    for index in range(j + 1, len(ticks)):
                        u = ticks[index]
                        if u >= stop:
                            break
                        if tone['midi'] % 12 not in {s['midi'] % 12 for s in chords[u]}:
                            stop = u
                            break
                    at, end = seconds(t), seconds(stop)
                    fresh.append(
                        {
                            'tick': t,
                            'ticks': stop - t,
                            'string': tone['string'],
                            'fret': tone['fret'],
                            'midi': tone['midi'],
                            'start': at,
                            'end': end,
                            'physicalSeconds': end - at,
                            'strength': n.get('strength', 0.7),
                            'techniques': [],
                            'kind': 'single',
                            'arranged': True,
                        }
                    )
        track['notes'] = (
            [n for n in track['notes'] if n['tick'] < lo]
            + fresh
            + [n for n in track['notes'] if n['tick'] >= hi]
        )
        changed += 1
    if not changed:
        return 0
    try:
        track['bars'] = written_bars(track['notes'], bars)
        validate({**score, 'tracks': [track, backing]})
    except ValueError as err:
        print(f'Сохранён исходный перебор: {err}', flush=True)
        return 0
    score['tracks'][0] = track
    return changed
