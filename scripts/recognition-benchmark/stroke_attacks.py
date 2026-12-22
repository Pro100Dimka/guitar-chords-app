"""Transient evidence for short, unpitched scratches and gaps in muted runs."""

import numpy as np
from fretboard import RATE


def attack(x, t):
    center = round(t * RATE)
    if center < 1600 or center + 1600 > len(x):
        return np.array([0, -140, -140, -140, -140, 0])
    window = x[center - 1600 : center + 1600]
    mag = abs(
        np.fft.rfft(np.lib.stride_tricks.sliding_window_view(window, 480)[::80] * np.hanning(480))
    )
    # Compare the attack with both sides of the hit to remove held notes.
    before, after = np.median(mag[:6], 0), np.median(mag[-6:], 0)
    peak = mag[8:-8]
    low = np.linalg.norm(peak[:, 2:8], axis=1)

    def db(a, b):
        return 20 * np.log10((a + 1e-7) / (b + 1e-7))

    floor = np.maximum(before, after)
    bands = peak[:, 12:210]
    residual = np.maximum(bands - floor[12:210], 0)
    energy = np.linalg.norm(residual, axis=1)
    k = np.argmax(energy)
    return np.array(
        [
            db(low.max(), np.linalg.norm(before[2:8])),
            db(energy[k], np.linalg.norm(floor[12:210])),
            db(residual[k].mean(), residual[k].max()),
            db(energy[k], 1),
            db(np.linalg.norm(residual[k, 60:]), energy[k]),
            db(low.max(), energy[k]),
        ]
    )


def percussion(bars, pulse, audio, drums, notes):
    """Look for recurring scratches even where no pitch survived decoding."""
    groups = {n['tick'] for n in notes}
    candidates = {}
    # Reject numerical noise relative to typical signal amplitude.
    floor_db = 20 * np.log10(np.std(audio) * 10 + 1e-7)
    for j, bar in enumerate(bars):
        for beat, (a, b) in enumerate(zip(bar['beats'], bar['beats'][1:])):
            for part in range(4):
                t = a + (b - a) * part / 4
                phase = beat * 4 + part
                tick = bar['tick'] + phase * pulse // 4
                if tick >= bar['tick'] + bar['ticks'] or tick in groups:
                    continue
                low, rise, flat, level, bright, balance = attack(audio, t)
                # Noise after a rest rises in all bands, including the bass.
                if (
                    rise < 0
                    or flat < -23
                    or bright < -12
                    or (low > 10 and balance > -6)
                    or level < floor_db
                ):
                    continue
                center = round(t * RATE)
                seg = audio[center - 800 : center + 800]
                if drums is None or len(drums) < center + 800:
                    continue
                d = drums[center - 800 : center + 800]
                # Remove the component explained by synchronous drum bleed.
                if abs(seg @ d) > 0.25 * np.linalg.norm(seg) * np.linalg.norm(d):
                    scale = (seg @ d) / (d @ d + 1e-12)
                    if center < 1600 or center + 1600 > len(drums):
                        continue
                    residual = (
                        audio[center - 1600 : center + 1600]
                        - scale * drums[center - 1600 : center + 1600]
                    )
                    _, rise, flat, level, bright, _ = attack(residual, 1600 / RATE)
                    if (
                        rise < 0
                        or flat < -23
                        or bright < -12
                        or np.linalg.norm(residual[800:2400]) < 0.5 * np.linalg.norm(seg)
                    ):
                        continue
                if rise < 3 or level < floor_db:
                    continue
                candidates[j, phase] = (tick, level, flat > -18 and bright > -6)
    hits = []
    for (j, phase), (tick, level, clear) in candidates.items():
        peers = [
            z
            for k in range(j - 4, j + 5)
            if k != j
            and (z := candidates.get((k, phase)))
            and bars[k]['ticks'] == bars[j]['ticks']
            and abs(z[1] - level) < 12
        ]
        if (
            (
                clear
                and any(
                    other != j
                    and bars[other]['ticks'] == bars[j]['ticks']
                    and abs(other - j) <= 4
                    and (slot - phase) % 4 == 0
                    and val[2]
                    for (other, slot), val in candidates.items()
                )
            )
            or len(peers) >= 2
            and (clear or any(z[2] for z in peers))
        ):
            hits.append((j, tick))
    return hits


def recover_muted(track, bars, pulse, audio, report):
    """Bridge one gap in a regular muted run only with a fresh bass attack."""
    by_tick = {}
    for n in track['notes']:
        by_tick.setdefault(n['tick'], []).append(n)
    step = pulse // 2
    for j, bar in enumerate(bars):
        for h, (a, b) in enumerate(zip(bar['beats'], bar['beats'][1:])):
            for k in (0, 1):
                tick = bar['tick'] + h * pulse + k * step
                if tick in by_tick or tick + step > bar['tick'] + bar['ticks']:
                    continue
                t = a + (b - a) * k / 2
                left = by_tick.get(tick - step, [])
                right = by_tick.get(tick + step, [])
                if not left or not right:
                    continue
                if any(
                    n['tick'] < tick - step and (n['end'] > t or n['tick'] + n['ticks'] > tick)
                    for n in track['notes']
                ):
                    continue
                if any(
                    'palmMute' not in n['techniques'] or not n.get('rhythmGrip')
                    for n in left + right
                ):
                    continue
                if left[0]['rhythmGrip'] != right[0]['rhythmGrip']:
                    continue
                if not left[0]['start'] < t < right[0]['start']:
                    continue
                if any(tick - step < s < tick + step for s in by_tick):
                    continue
                common = [
                    n
                    for n in left
                    if any(m['string'] == n['string'] and m['midi'] == n['midi'] for m in right)
                ]
                if len(common) < 2 or attack(audio, t)[0] < 6:
                    continue
                for n in left:
                    n['ticks'] = min(n['ticks'], step)
                    n['end'] = min(n['end'], t)
                    n['physicalSeconds'] = n['end'] - n['start']
                end = min(right[0]['start'], t + 0.4)
                for n in common:
                    track['notes'].append(
                        dict(n, tick=tick, ticks=step, start=t, end=end, physicalSeconds=end - t)
                    )
                report.append((j + 1, tick, 'palmMute'))
