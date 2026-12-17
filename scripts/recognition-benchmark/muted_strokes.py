"""Opt-in analysis of damped strumming. Runs after assignment of stereo roles."""

from itertools import groupby

import numpy as np
from fretboard import RATE
from notation import written_bars
from score import validate
from stroke_attacks import attack, percussion, recover_muted


def features(x, times):
    # Track short changes of spectral energy before the next stroke.
    windows = np.hanning(640)
    rows = []
    for t, stop in zip(times, list(times[1:]) + [len(x) / RATE]):
        start = round((t - 0.04) * RATE)
        block = x[max(0, start) : min(len(x), round(min(stop - 0.02, t + 0.19) * RATE))]
        if len(block) < 1120:
            rows.append([0, 0, 0, -100, -140, -140])
            continue
        mag = abs(
            np.fft.rfft(np.lib.stride_tricks.sliding_window_view(block, 640)[::160] * windows)
        )
        low = np.linalg.norm(mag[:, 3:10], axis=1)
        top = np.linalg.norm(mag[:, 12:180], axis=1)
        peak = int(np.argmax(top[: min(len(top) - 2, 10)]))

        def db(a, b):
            return 20 * np.log10((a + 1e-7) / (b + 1e-7))

        band = mag[peak, 12:180]
        rows.append(
            [
                db(low.max(), top.max()),
                db(top[peak], np.mean(top[-3:])),
                db(low.max(), np.mean(low[-3:])),
                db(np.mean(band), np.max(band)),
                db(top[peak], 1),
                db(low.max(), 1),
            ]
        )
    return np.array(rows).reshape(-1, 6)


def classify(z, typical):
    # A short broadband click should have no strong sustained pitched component.
    _, fall, bassfall, flat, level, _ = z.T
    dead = (flat > -10) & (fall > 10) & (bassfall > 6) & (level > typical[4] - 9)
    # Repeated low-frequency damping with noisy upper partials. Compare
    # against the track's own spectrum to allow for different guitar tones.
    muted = (
        np.median(bassfall) > max(4, typical[2] + 1.5)
        and np.median(flat) > typical[3] + 2
        and np.median(level) > typical[4] - 9
    )
    return muted, dead


def review(score, index, audio, drums):
    track = score['tracks'][index]
    setup = track['setup']
    bars = score['clock']['bars']
    starts = [b['tick'] for b in bars]
    # Measure decay independently of the note detector, including missed strokes.
    grid = []
    owner = []
    for j, bar in enumerate(bars):
        for a, b in zip(bar['beats'], bar['beats'][1:]):
            grid.extend([a, (a + b) / 2])
            owner.extend([j, j])
    if not grid or not np.any(audio):
        return []
    spectral = features(audio, grid)
    pulse = score['clock']['pulseTicks']
    # Note segmentation can cut off the tail as soon as another string starts.
    # Keep the independent beat-window decay for on-grid attacks.
    beat_decay = dict(
        zip(
            (
                bar['tick'] + k * pulse // 2
                for bar in bars
                for k in range(2 * (len(bar['beats']) - 1))
            ),
            spectral[:, 2],
            strict=True,
        )
    )
    typical = np.median(spectral, axis=0)
    candidate = set()
    for j in range(len(bars)):
        local = spectral[np.asarray(owner) == j]
        if len(local) < 4:
            continue
        med = np.median(local, axis=0)
        # Distorted instruments can sustain upper harmonics. Cleaner
        # muted passages instead show a pronounced treble decay.
        if classify(local, typical)[0] or (med[1] > 10 and med[2] > 3 and med[5] > typical[5] - 6):
            candidate.add(j)
    # Bridge only a noisy, weakly damping bar inside a longer run.
    candidate.update(
        [
            j
            for j in range(1, len(bars) - 1)
            if {j - 2, j - 1, j + 1, j + 2} <= candidate
            and np.median(spectral[np.asarray(owner) == j, 3]) > typical[3] + 2
        ]
    )
    rows = {}
    for tick, group in groupby(track['notes'], key=lambda n: n['tick']):
        notes = list(group)

        rows.setdefault(int(np.searchsorted(starts, tick, 'right')) - 1, []).append(notes)
    groups = [g for row in rows.values() for g in row]
    times = [g[0]['start'] for g in groups]
    z = features(audio, times)

    dropped = set()
    report = []
    cursor = 0
    for bar, row in rows.items():
        local = z[cursor : cursor + len(row)]
        cursor += len(row)
        _, dead = classify(local, typical)
        muted = bar in candidate and (bar - 1 in candidate or bar + 1 in candidate)
        for group, click, values in zip(row, dead, local):
            first = group[0]
            grip = first.get('rhythmGrip')
            if not grip and not click:
                if (
                    muted
                    and len(row) >= 4
                    and any(len(g) > 1 for g in row)
                    and (
                        beat_decay.get(first['tick'], values[2]) >= 6
                        or attack(audio, first['start'])[0] >= 3
                    )
                    and not any(n['techniques'] for n in group)
                ):
                    for n in group:
                        n['techniques'] = ['palmMute']
                    report.append((bar + 1, first['tick'], 'palmMute'))
                continue
            if click:
                if not grip and (len(group) < 2 or any(n['techniques'] for n in group)):
                    continue
                start = max(0, round((first['start'] - 0.04) * RATE))
                a = audio[start : start + 2400]
                d = drums[start : start + len(a)] if drums is not None else []
                if len(d) != len(a) or not len(a):
                    continue
                if abs(np.dot(a, d)) > 0.35 * np.linalg.norm(a) * np.linalg.norm(d):
                    continue
                technique = 'deadNote'
            elif muted and len(row) >= 4 and values[4] > typical[4] - 12:
                ids = [j for j, f in enumerate(grip) if f >= 0]
                midi = [int(setup['tuning'][j] + setup['capo'] + grip[j]) for j in ids]
                technique = 'palmMute'
                if [m - midi[0] for m in midi[:3]] == [0, 7, 12]:
                    # Keep the octave only if it was detected in the stroke.
                    width = 3 if any(n['midi'] == midi[2] for n in group) else 2
                    if not any((n['midi'] - midi[0]) % 12 in (0, 7) for n in group):
                        continue
                    for k, j in enumerate(ids[:width]):
                        if k == len(group):
                            new = first.copy()
                            group.append(new)
                            track['notes'].append(new)
                        group[k].update(
                            string=6 - j, fret=grip[j], midi=midi[k], kind='simultaneous'
                        )
                    dropped.update(id(n) for n in group[width:])
                    group = group[:width]
            else:
                continue
            for n in group:
                n['techniques'] = [technique]
            report.append((bar + 1, first['tick'], technique))
    track['notes'] = [n for n in track['notes'] if id(n) not in dropped]
    recover_muted(track, bars, pulse, audio, report)
    scratches = percussion(bars, pulse, audio, drums, track['notes'])
    track['deadStrokes'] = [tick for _, tick in scratches]
    report.extend((j + 1, tick, 'deadNote') for j, tick in scratches)
    if report:
        track['notes'] = sorted(track['notes'], key=lambda n: n['tick'])
        track['bars'] = written_bars(track['notes'], bars)
        validate(score)
    return report
