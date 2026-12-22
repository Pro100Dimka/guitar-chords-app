"""Experimental pitch checks at transitions from a centred lead to a wide rhythm."""

import numpy as np
from fretboard import RATE
from joint_roles import collect, positions
from notation import written_bars
from repeated_picking import runs
from stereo_roles import detect_windows, response_grid


def innovation(audio, t, pitches):
    # 80 ms Hann windows, spaced by 25 ms at the shared 16 kHz rate.
    # Prediction error from phase and magnitude of two preceding frames.
    freq = 440 * 2.0 ** ((pitches - 69) / 12)
    bins = np.rint(freq[:, None] * np.arange(1, 6) * 8192 / RATE).astype(int)
    k = round(t * RATE)
    centers = np.arange(-6, 6) * 400 + k
    if centers[0] < 640 or centers[-1] + 640 > len(audio):
        return np.zeros((10, len(pitches))), np.zeros((12, len(pitches), 5))
    windows = audio[centers[:, None] + np.arange(-640, 640)]
    spectrum = np.fft.rfft(windows * np.hanning(1280)[None, :, None], 8192, axis=1)
    z = spectrum[:, bins, :]
    amp = np.linalg.norm(z, axis=-1)
    floor = 0.5 * (
        np.linalg.norm(spectrum[:, bins - 11, :], axis=-1)
        + np.linalg.norm(spectrum[:, bins + 11, :], axis=-1)
    )
    peak = (amp - floor).clip(0)
    phase = z[1:-1] * z[:-2].conj()
    predicted = z[1:-1] * phase / (abs(phase) + 1e-7)
    residual = np.linalg.norm(z[2:] - predicted, axis=-1)
    dominance = peak[2:] / (amp[2:] + 1e-7)
    activation = dominance * np.minimum(residual, amp[2:]) * (amp[2:] >= amp[1:-1])
    novelty = np.sqrt(activation[:, :, 0] * activation[:, :, 1:].sum(2))
    return novelty, peak


def evidence(audio, t, pitches):
    onset, peak = innovation(audio, t, pitches)
    change = onset[2:8].max(0)
    strength = peak[4:, :, 0].max(0)
    # Silence, pure vibrato and steady partials must not win by normalization.
    level = peak.max()
    valid = (change > 0.08 * level) & (strength > 0.1 * level)
    return np.where(valid, change / (change.max() + 1e-6) * strength / (level + 1e-6), 0)


def rearticulated(audio, t, m):
    onset, peak = innovation(audio, t, np.array([m]))
    envelope = peak[:, 0, 0]
    level = envelope.max()
    return level > 1e-6 and onset[2:8, 0].max() > 0.2 * level and np.ptp(envelope) > 0.25 * level


def propose(stereo, lead, t, pitches):
    if t < 0:
        return None
    k = round(t * RATE)
    if np.linalg.norm(lead[k : k + 1600]) < 0.04 * np.linalg.norm(stereo[k : k + 1600]):
        return None
    rank = np.sqrt(evidence(stereo, t, pitches) * evidence(lead, t, pitches))
    if rank.max() < 0.1:
        return None
    m = int(pitches[rank.argmax()])
    if rearticulated(stereo, t, m) or rearticulated(lead, t, m):
        return m
    return None


def locally_voiced(audio, t, m):
    if not 40 <= m <= 83:
        return False
    onset, peak = innovation(audio, t, np.array([m]))
    mag = peak[4:, 0, :].max(0)
    return (
        mag[0] > 0.25 * mag.max()
        and onset[2:8, 0].max() > 0.1 * mag.max()
        and mag[1:].max() > 0.1 * mag[0]
    )


def correct(score, stereo, guitar, lead, sources, *, extend=True):
    """Review a monophonic response using aligned HT, RoFormer guitar and lead PCM."""
    if len(score['tracks']) != 2 or not score.get('clock') or stereo is None:
        return []
    times, ticks = response_grid(score)
    if not len(times) or any(y is None or len(y) != len(stereo) for y in (guitar, lead)):
        return []
    groups = detect_windows(stereo, times)
    if len(groups) < 2:
        return []
    rhythm, melody = score['tracks']
    events = {n['tick']: n for n in melody['notes']}
    if any(
        x['end'] > y['start'] or x['tick'] + x['ticks'] > y['tick']
        for x, y in zip(melody['notes'], melody['notes'][1:])
    ):
        return []
    occupied = {(n['tick'], n['midi']) for n in rhythm['notes']}
    step = score['clock']['pulseTicks'] // 2
    setup = melody['setup']
    votes = collect(sources, times)
    updates = []

    def prior(a, b, j, m):
        return sum(
            events.get(ticks[u + j], {}).get('midi') == m
            for u, v in groups
            if v - u == b - a and 0 < abs(a - u) <= 8 * (b - a)
        )

    def replace(i, m, string, fret):
        tick = int(ticks[i])
        if (tick, m) in occupied or fret + setup['capo'] > 24:
            return
        if not any(rearticulated(audio, times[i], m) for audio in (stereo, guitar)):
            return
        n = events[tick]
        updates.append((tick, n['midi'], m))
        n.update(midi=m, string=string, fret=fret)

    # A missing final pluck of an otherwise verified adjacent-string sweep.
    for start, line in runs(groups, votes, times, sources, setup):
        if not all(
            events.get(ticks[start + j], {}).get('midi') == p[0] for j, p in enumerate(line[:-1])
        ):
            continue
        i = start + len(line) - 1
        m, string, fret = line[-1]
        n = events.get(ticks[i])
        if not n or n['midi'] != line[-2][0] or votes[i, m].any():
            continue
        if all(locally_voiced(audio, times[i], m) for audio in (stereo, guitar)):
            replace(i, m, string, fret)
    for a, b in groups:
        for i in range(a, b):
            n = events.get(ticks[i])
            if not n:
                continue
            m = n['midi'] - 12
            if m < 40 or votes[i, m].sum() < 2 or votes[i, m + 12, 2] or prior(a, b, i - a, m) < 2:
                continue
            if not all(locally_voiced(audio, times[i], m) for audio in (stereo, guitar)):
                continue
            if any(
                innovation(y, times[i], np.array([m, m + 12]))[0][2:8].max(0).argmax() != 0
                for y in (stereo, guitar)
            ):
                continue
            choices = [p for p in positions(setup) if p[0] == m and p[2] + setup['capo'] <= 24]
            if choices:
                replace(
                    i, *min(choices, key=lambda p: abs(p[2] - n['fret']) + abs(p[1] - n['string']))
                )
    # Use the first grid slot beyond the stereo boundary. Require both
    # a local onset and an independently supported ending in another phrase.
    pitches = np.arange(40, 84)
    tails = {}
    for a, b in groups:
        if (
            not extend
            or b + 1 >= len(times)
            or ticks[b] in events
            or times[b + 1] - times[b] > 0.65
        ):
            continue
        if not any(ticks[k] in events for k in range(max(a, b - 2), b)):
            continue
        m = propose(stereo, lead, times[b], pitches)
        if m is None or (ticks[b], m) in occupied:
            continue
        k = round(times[b] * 100)
        if (
            not votes[b, m].any()
            and max(src['gaps'][max(0, k - 5) : k + 6, m - 21].max(initial=0) for src in sources)
            < 0.2
        ):
            continue
        tails[a, b] = m
    for (a, b), m in tails.items():
        if not any(
            p == m and v - u == b - a and 0 < abs(a - u) <= 8 * (b - a)
            for (u, v), p in tails.items()
        ):
            continue
        start, end = map(float, times[b : b + 2])
        tick = int(ticks[b])
        if end > score['duration'] or start < 0 or start >= end:
            continue
        if any(
            n['tick'] < tick + step
            and n['tick'] + n['ticks'] > tick
            or n['start'] < end
            and n['end'] > start
            for n in melody['notes']
        ):
            continue
        last = events.get(ticks[b - 1]) or events[ticks[b - 2]]
        choices = [p for p in positions(setup) if p[0] == m and p[2] + setup['capo'] <= 24]
        if not choices:
            continue
        _, string, fret = min(
            choices, key=lambda p: abs(p[2] - last['fret']) + abs(p[1] - last['string'])
        )
        melody['notes'].append(
            {
                'tick': tick,
                'ticks': step,
                'start': start,
                'end': end,
                'physicalSeconds': end - start,
                'midi': m,
                'string': string,
                'fret': fret,
                'kind': 'single',
                'techniques': [],
                'strength': 0.65,
            }
        )
        updates.append((tick, None, m))
    if updates:
        melody['notes'].sort(key=lambda n: n['tick'])
        melody['bars'] = written_bars(melody['notes'], score['clock']['bars'])
    return updates
