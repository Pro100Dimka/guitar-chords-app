"""Repair an unstable opening downbeat or a slow, subdivided picking clock."""

from collections import defaultdict

import numpy as np
from notation import written_bars
from recurring_layer import find_figure
from score import validate


def bars_from(times, width, pulse):
    out = []
    for j in range(0, len(times) - 1, width):
        beats = list(map(float, times[j : j + width + 1]))
        n = len(beats) - 1
        out.append(
            {
                'number': len(out) + 1,
                'tick': j * pulse,
                'ticks': n * pulse,
                'beats': beats,
                'bpm': round(60 * n / (beats[-1] - beats[0])),
                'pickup': n < width,
            }
        )
    return out


def fast_grid(score):
    clock = score['clock']
    pulse = clock['pulseTicks']
    bars = clock['bars']
    if pulse != score['ppq'] or clock['bpm'] * 3 > 220:
        return False
    times = [b for bar in bars for b in bar['beats'][:-1]] + [bars[-1]['beats'][-1]]
    notes = [n for tr in score['tracks'] for n in tr['notes']]
    figure = find_figure(notes, pulse, 12 * (len(times) - 1))
    if not figure:
        return False
    d, _, pattern = figure
    # Compare straight and ternary subdivisions of the tracked slow pulse.
    positions = {n['tick'] for n in notes}
    binary = sum((4 * t) % pulse == 0 for t in positions)
    ternary = sum((6 * t) % pulse == 0 for t in positions)
    if ternary <= binary or ternary < 0.75 * len(positions):
        return False
    # The repeated figure must itself span whole groups on the finer clock.
    width = d // 12
    if width not in (3, 4) or not all(t % 2 == 0 for t, m in pattern):
        return False
    refined = np.interp(np.arange((len(times) - 1) * 3 + 1) / 3, np.arange(len(times)), times)
    clock.update(
        meter=[width, 4],
        bars=bars_from(refined, width, pulse),
        bpm=round(60 / np.median(np.diff(refined))),
    )
    for track in score['tracks']:
        for n in track['notes']:
            n['tick'] *= 3
            n['ticks'] *= 3
        track['deadStrokes'] = [t * 3 for t in track.get('deadStrokes', [])]
    return True


def opening(score):
    clock = score['clock']
    pulse = clock['pulseTicks']
    bars = clock['bars']
    width = clock['meter'][0]
    if not bars[0]['pickup'] or len(bars) < 10 or clock['meter'][1] != 4:
        return False
    start = bars[0]['beats'][0]
    period = 60 / clock['bpm']
    for j, bar in enumerate(bars[: len(bars) // 2]):
        beats = (bar['beats'][0] - start) / period
        count = round(beats)
        if count < width * 2 or count % width or abs(beats - count) > 0.08:
            continue
        if any(
            abs((r['beats'][0] - start) / period - count - k * width) > 0.1
            for k, r in enumerate(bars[j : j + 8])
        ):
            continue
        if abs(bar['tick'] / pulse - count) < 0.5:
            return False
        dt = (bar['beats'][0] - start) / count
        early = [n for n in score['tracks'][0]['notes'] if n['tick'] < bar['tick']]
        pos = np.array([(n['start'] - start) / dt * 4 for n in early])
        if len(pos) < 12 or np.mean(abs(pos - np.rint(pos)) < 0.25) < 0.75:
            continue
        prefix = bars_from(np.linspace(start, bar['beats'][0], count + 1), width, pulse)
        shift = count * pulse - bar['tick']
        for tr in score['tracks']:
            if tr.get('deadStrokes') and min(tr['deadStrokes']) < bar['tick']:
                return False
        for tr in score['tracks']:
            ticks = defaultdict(list)
            for n in tr['notes']:
                ticks[n['tick']].append(n)
            last = count * pulse
            for t, group in sorted(ticks.items(), reverse=True):
                if t >= bar['tick']:
                    for n in group:
                        n['tick'] += shift
                    continue
                target = max(
                    0, round((min(n['start'] for n in group) - start) / dt * 4) * pulse // 4
                )
                target = min(last - pulse // 8, target)
                if target < 0:
                    raise ValueError('Opening too dense')
                for n in group:
                    n['tick'] = target
                    # Undo rests caused by a displaced beat when the string
                    # actually rings to the following attack.
                    if abs(n['end'] - (start + dt * last / pulse)) < dt / 8:
                        n['ticks'] = last - target
                    else:
                        n['ticks'] = min(
                            last - target,
                            max(pulse // 8, round(n['ticks'] / (pulse // 8)) * (pulse // 8)),
                        )
                last = target
            tr['deadStrokes'] = [t + shift for t in tr.get('deadStrokes', [])]
        clock['bars'] = prefix + [
            dict(r, number=len(prefix) + k + 1, tick=r['tick'] + shift)
            for k, r in enumerate(bars[j:])
        ]
        return True
    return False


def fade_pickup(score, guitar, gaps):
    from fretboard import RATE

    clock = score['clock']
    bar = clock['bars'][0]
    if not bar['pickup'] or len(clock['bars']) < 2:
        return False
    h = RATE // 25
    start = round(bar['beats'][0] * RATE)
    stop = round(bar['beats'][-1] * RATE)
    segment = guitar[max(start, 0) : stop]
    size = len(segment) // h
    if size < 10:
        return False
    rms = np.sqrt(np.mean(segment[: size * h].reshape(size, h) ** 2, axis=1))
    if rms.max() < 1e-6:
        return False
    db = 20 * np.log10(rms / rms.max() + 1e-6)
    # A smooth swell without the fast rise and decay of a pluck.
    if (
        np.corrcoef(np.arange(size), db)[0, 1] < 0.94
        or db[-1] - db[0] < 14
        or min(np.diff(db)) < -4
    ):
        return False
    track = score['tracks'][0]
    early = [n for n in track['notes'] if n['tick'] < bar['ticks']]
    if not early or any(n['tick'] + n['ticks'] > bar['ticks'] for n in early):
        return False
    for n in early:
        k = round(n['start'] * 100)
        if (
            not 21 <= n['midi'] <= 108
            or gaps[max(0, k - 5) : k + 6, n['midi'] - 21].max(initial=0) > 0.4
        ):
            return False
    track['notes'] = [n for n in track['notes'] if n['tick'] >= bar['ticks']]
    return True


def revise(score, guitar, gaps, split):
    from copy import deepcopy

    if not score.get('clock') or not score['clock'].get('bars'):
        return False
    trial = deepcopy(score)
    try:
        if not apply_clock(trial, guitar, gaps, split):
            return False
        for track in trial['tracks']:
            track['bars'] = written_bars(track['notes'], trial['clock']['bars'])
        validate(trial)
    except ValueError as error:
        print(f'Исходная сетка сохранена, правка отклонена: {error}', flush=True)
        return False
    score.update(trial)
    return True


def apply_clock(trial, guitar, gaps, split):
    if split and fast_grid(trial):
        # Write a chord as one gesture until the next stroke; sound tails live
        # in start/end, independently of the duration printed in the score.
        pulse = trial['clock']['pulseTicks']
        groups = defaultdict(list)
        for n in trial['tracks'][1]['notes']:
            groups[n['tick']].append(n)
        for t, u in zip(sorted(groups), sorted(groups)[1:]):
            if 0 < u - t <= pulse * 1.5 and not any(
                set(n['techniques']) - {'letRing'} for n in groups[t]
            ):
                for n in groups[t]:
                    n['ticks'] = u - t
    elif not (fade_pickup(trial, guitar, gaps) or opening(trial)):
        return False
    return True
