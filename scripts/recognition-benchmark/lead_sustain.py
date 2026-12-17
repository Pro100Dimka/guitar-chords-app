from collections import Counter

import numpy as np
from fretboard import RATE
from notation import written_bars


def profile(audio, midi, t):
    k = round(t * RATE)
    if k < 1920 or k + 1920 > len(audio):
        return None
    block = audio[k - 1920 : k + 1920]
    f = 440 * 2 ** ((midi - 69) / 12)
    frames = np.lib.stride_tricks.sliding_window_view(block, 640)[::160] * np.hanning(640)
    carrier = np.sum(frames * np.exp(-2j * np.pi * f * np.arange(640) / RATE), axis=1)
    spec = abs(np.fft.rfft(frames))
    amp = abs(carrier)
    steps = carrier[1:] * carrier[:-1].conj()
    bend = abs(np.angle(steps[1:] * steps[:-1].conj()))
    # Compare upper partials with nearby frequencies in previous frames.
    high = spec[:, 60:240]
    band = np.maximum.reduce([high[:, :-2], high[:, 1:-1], high[:, 2:]])
    novelty = np.maximum(0, high[2:, 1:-1] - np.maximum(band[:-2], band[1:-1]))
    burst = np.linalg.norm(novelty, axis=1).max()
    return (
        amp.min() / (spec.max() + 1e-9),
        amp.min() / (amp.max() + 1e-9),
        bend[3:-3].max(),
        amp[10:].max() / (amp[:10].max() + 1e-9),
        burst / (amp.max() + 1e-9),
    )


def snap(audio, t):
    k = round(t * RATE)
    frames = np.lib.stride_tricks.sliding_window_view(audio[k - 1600 : k + 1600], 160)[::80]
    high = np.linalg.norm(np.fft.rfft(frames * np.hanning(160))[:, 25:72], axis=1)
    return high[9:-9].max() / (np.median(high) + 1.0e-7)


def continuous(voice, source, pitch, time):
    # A sweep can brighten upper harmonics without breaking the carrier.
    stem = profile(voice, pitch, time)
    raw = profile(source, pitch, time)
    if stem is None or raw is None:
        return False
    level, floor, curve, growth, noise = stem
    return bool(
        level > 0.28
        and floor > 0.32
        and curve < 0.5
        and growth < 1.5
        and noise < 0.32
        and snap(voice, time) < 3
        and raw[0] > 0.05
        and raw[1] > 0.25
        and raw[2] < 0.55
        and raw[3] < 2
    )


def pitch_motion(audio, m, t):
    """Track the fundamental and first two overtones at 5 ms intervals."""
    k = round(t * RATE)
    f = 440 * 2 ** ((m - 69) / 12)
    size = round(np.clip(10 * RATE / f, 480, 1120))
    step = RATE // 200
    h = size // 2 + step * 20
    if k < h or k + h >= len(audio):
        return None
    frames = np.lib.stride_tricks.sliding_window_view(audio[k - h : k + h], size)[
        ::step
    ] * np.hanning(size)
    harmonics = np.arange(1, 4)
    basis = np.exp(-2j * np.pi * f * np.outer(harmonics, np.arange(size)) / RATE)
    z = frames @ basis.T
    amp = abs(z)
    drift = np.angle(z[1:] * z[:-1].conj() * np.exp(-2j * np.pi * f * step * harmonics / RATE))
    hz = f + drift * RATE / (2 * np.pi * step * harmonics)
    cents = 1200 * np.log2(np.maximum(1, hz) / f)
    return cents[6:-6], amp[6:-6]


def modulated(voice, source, pitch, t):
    # A bend or vibrato moves the fundamental and its harmonics together.
    # A narrow filter sweep can alter their relative levels independently.
    stem = profile(voice, pitch, t)
    raw = profile(source, pitch, t)
    if not stem or not raw:
        return False
    level, floor, curve, growth, noise = stem
    if (
        level < 0.18
        or floor < 0.25
        or curve > 0.8
        or growth > 1.6
        or noise > 0.7
        or snap(voice, t) > 2.7
    ):
        return False
    track = pitch_motion(voice, pitch, t)
    if track is None:
        return False
    cents, amp = track
    carrier = cents[:, 0]
    if not 30 < np.ptp(carrier) < 150 or max(abs(np.diff(carrier))) > 40:
        return False
    agreement = np.median(abs(cents[:, 1:] - carrier[:, None]), axis=0)
    strength = amp.mean(0)
    if not np.any((agreement < 15) & (strength[1:] > 0.25 * strength[0])):
        return False
    # Even in a dense mix the same pitch must persist across the boundary.
    return raw[0] > 0.04 and raw[1] > 0.12 and raw[2] < 1.25 and raw[3] < 2


def merge_sustains(track, bars, voice, source, predictions, gaps):
    """Follow each pitch across intervening notes without crossing a pluck on its string."""
    notes = track['notes']
    counts = Counter(n['tick'] for n in notes)
    kept = []
    changes = []
    by_pitch = {}
    by_string = {}
    linked = set()
    preceding = {}
    for n in notes:
        s = n['string']
        if set(n['techniques']) - {'letRing'} and s in preceding:
            linked.add(id(preceding[s]))
        preceding[s] = n
    for n in notes:
        t = n['start']
        pitch = n['midi']
        prev = by_pitch.get(pitch)
        end = n['tick'] + n['ticks']
        same = prev and prev['string'] == n['string']
        joined = (
            same and prev['tick'] + prev['ticks'] == n['tick'] and abs(prev['end'] - t) <= 0.015
        )
        # A duplicate on another string is only redundant if already covered
        # in both the physical performance and the written rhythm.
        covered = (
            prev and not same and prev['tick'] + prev['ticks'] >= end and prev['end'] >= n['end']
        )
        if (
            not (joined or covered)
            or by_string[prev['string']] is not prev
            or n['kind'] not in ('single', 'arpeggio')
            or (
                prev['kind'] not in ('single', 'arpeggio')
                and not (covered and prev['kind'] == 'simultaneous')
            )
            or (n['kind'] == prev['kind'] == 'arpeggio' and not covered)
            or counts[n['tick']] != 1
            or n['tick'] <= prev['tick']
            or 'ridgeEnd' not in prev
            or 'ridgeEnd' not in n
            or prev['ridgeEnd'] < t + 0.09
            or abs(prev['ridgeEnd'] - n['ridgeEnd']) > 0.06
            or (covered and id(n) in linked)
            or n.get('phaseReset')
            or n.get('strokeRepeat')
            or (set(prev['techniques']) | set(n['techniques'])) - {'letRing'}
        ):
            kept.append(n)
            by_pitch[pitch] = by_string[n['string']] = n
            continue
        k = round(t * 100)
        window = gaps[max(0, k - 7) : k + 8, pitch - 21]
        vote = any(m == pitch and abs(start - t) < 0.08 for start, m, _ in predictions)
        classic = (
            joined
            and prev is kept[-1]
            and counts[prev['tick']] == 1
            and prev['kind'] == n['kind'] == 'single'
        )
        if (
            not len(window)
            or window.max() >= 0.5
            or not (
                (
                    classic
                    and (not vote or window.max() < 0.2)
                    and continuous(voice, source, pitch, t)
                )
                or modulated(voice, source, pitch, t)
            )
        ):
            kept.append(n)
            by_pitch[pitch] = by_string[n['string']] = n
            continue
        if joined:
            prev.update(
                end=n['end'],
                physicalSeconds=n['end'] - prev['start'],
                ticks=end - prev['tick'],
                ridgeEnd=max(prev['ridgeEnd'], n['ridgeEnd']),
                techniques=list(n['techniques']),
            )
        changes.append((t, pitch))
    if changes:
        track['notes'] = kept
        track['bars'] = written_bars(kept, bars)
    return changes
