"""Offline diagnostic. Compare a recurring picked figure against independent strum evidence."""

from collections import defaultdict

import numpy as np
from fretboard import RATE


def find_figure(notes, pulse, count):
    groups = defaultdict(list)
    for n in notes:
        groups[round(n['tick'] * 12 / pulse)].append(n['midi'])
    sparse = {t: g[0] for t, g in groups.items() if len(g) == 1}
    periods = []
    for length in range(2, 13):
        d = 12 * length
        matches = sum(sparse.get(t + d) == m for t, m in sparse.items())
        periods.append((matches, -length))
    length = -max(periods)[1]
    d = length * 12
    seeds = []
    for t in range(0, count - 2 * d + 1, 12):
        same = [
            (u, sparse[t + u])
            for u in range(d)
            if t + u in sparse and sparse[t + u] == sparse.get(t + u + d)
        ]
        if len({m for _, m in same}) >= 4:
            seeds.append((len(same), -t, same))
    if not seeds:
        return None
    _, s, pattern = max(seeds)
    return d, s, pattern


def inspect_layers(notes, clock, stereo, predictions, strums):
    if not clock or not clock.get('bars') or not clock.get('pulseTicks') or not len(predictions):
        return None
    bars = clock['bars']
    beats = np.array([b for bar in bars for b in bar['beats'][:-1]] + [bars[-1]['beats'][-1]])
    count = (len(beats) - 1) * 12
    figure = find_figure(notes, clock['pulseTicks'], count)
    if not figure:
        return None
    # Phase is measured in twelfths of a beat. A matching chord may
    # itself contain the predicted note, so never split on this count alone.
    d, s, pattern = figure
    pr = np.asarray(predictions)
    x = stereo
    audio = np.stack([x.mean(1), (x[:, 0] - x[:, 1]) * 0.5], axis=0)
    pos = np.interp(np.arange(count) / 12, np.arange(len(beats)), beats)
    frames = np.rint(pos * RATE).astype(int)
    ms = sorted({m for t, m in pattern})
    hz = 440 * 2 ** ((np.array(ms) - 69) / 12)
    bins = np.rint(hz[:, None] * np.arange(1, 5) * 4096 / RATE).astype(int)
    curve = np.zeros((count, len(ms), 2))
    for j, k in enumerate(frames):
        if k < 1600 or k + 1600 > len(x):
            continue
        f = np.abs(
            np.fft.rfft(audio[:, k - 1600 : k + 1600].reshape(2, 2, 1600) * np.hanning(1600), 4096)
        )
        y = np.maximum(0, f[:, 1] - f[:, 0])
        diff = np.maximum(0, y[:, bins] - (y[:, bins - 4] + y[:, bins + 4]) / 2)
        curve[j] = np.sqrt(diff).mean(2).T

    result = []
    for idx in range(0, len(bars), 3):
        last = bars[min(idx + 2, len(bars) - 1)]
        t0 = round(bars[idx]['tick'] * 12 / clock['pulseTicks'])
        t1 = min(count, round((last['tick'] + last['ticks']) * 12 / clock['pulseTicks']))
        ref = curve[t0:t1]
        if len(ref) < d:
            continue
        expected = {t: m for t, m in pattern}
        levels = []
        for q in range(d):
            tests = [
                curve[u, ms.index(m)] / (ref[:, ms.index(m)].mean(0) + 1e-5)
                for t, m in pattern
                for u in range(t0 + ((t - s + q - t0) % d), t1, d)
            ]
            levels.append(np.mean(tests, axis=0))
        phase = int(np.argmax(np.mean(levels, axis=1)))
        # Count each group of simultaneous model onsets only once.
        events = sorted(
            (at, int(m))
            for at, m, *_ in pr
            if pos[t0] <= at < beats[-1] and (t1 == count or at < pos[t1])
        )
        chords = 0
        coincident = 0
        j = 0
        while j < len(events):
            at = events[j][0]
            pitches = set()
            while j < len(events) and events[j][0] - at < 0.065:
                pitches.add(events[j][1])
                j += 1
            k = round(at * 100)
            if len(pitches) < 3 or strums[max(0, k - 5) : k + 7, :2].max(initial=0) < 0.35:
                continue
            u = int(np.argmin(abs(pos - at)))
            m = expected.get((u + s - phase) % d)
            chords += 1
            if m in pitches and len(pitches - {m}) >= 3:
                coincident += 1
        result.append((idx + 1, min(idx + 3, len(bars)), phase, levels[phase], chords, coincident))
    return d, [((u - s) % d, m) for u, m in pattern], result


def strummed_ticks(groups, pulse, strums):
    """Require a run of actual chords. A strum peak alone also fires on picking."""
    strong = []
    for tick, notes in sorted(groups.items()):
        if len({n['midi'] for n in notes}) < 3:
            continue
        frame = round(min(n['start'] for n in notes) * 100)
        if strums[max(0, frame - 5) : frame + 6, :2].max(initial=0) >= 0.35:
            strong.append(tick)
    anchors = set()
    for a, b, c in zip(strong, strong[1:], strong[2:]):
        if c - a <= 2 * pulse:
            anchors.update((a, b, c))
    return {
        t
        for t, notes in groups.items()
        if len(notes) >= 2 and any(0 <= t - u <= pulse for u in anchors)
    }


def split_layers(score, stereo, predictions, strums):
    """Experimental partition only. Do not invent missing notes from the motif."""
    from notation import written_bars
    from score import validate

    if len(score['tracks']) != 1:
        return False
    tr = score['tracks'][0]
    clock = score['clock']
    analysis = inspect_layers(tr['notes'], clock, stereo, predictions, strums)
    if not analysis:
        return False
    d, pattern, regions = analysis
    mixed = [
        r for r in regions if r[4] >= len(pattern) and r[5] >= len(pattern) // 2 and min(r[3]) > 1
    ]
    if len(mixed) < 2 or not any(r[4] < len(pattern) // 2 and min(r[3]) > 2 for r in regions):
        return False
    pulse = clock['pulseTicks']
    bars = clock['bars']
    expected = dict(pattern)
    # Phases are relative to the beginning of the song.
    by_tick = defaultdict(list)
    for n in tr['notes']:
        by_tick[n['tick']].append(n)
    contacts = strummed_ticks(by_tick, pulse, strums)
    if not contacts:
        return False
    picked = [n for n in tr['notes'] if n['tick'] not in contacts]
    for first, last, phase, level, chords, _ in regions:
        start = bars[first - 1]['tick']
        end = bars[last - 1]['tick'] + bars[last - 1]['ticks']
        for t, g in by_tick.items():
            if not start <= t < end or t not in contacts or len(g) < 3:
                continue
            target = expected.get((round(t * 12 / pulse) - phase) % d)
            matches = [n for n in g if n['midi'] == target]
            if matches and t not in tr.get('deadStrokes', ()):
                picked.append(matches[0])
    picked.sort(key=lambda n: n['start'])
    ids = {id(n) for n in picked}
    rhythm = [n for n in tr['notes'] if id(n) not in ids]
    if not rhythm or not picked:
        return False
    parts = []
    for seq, dead in [(picked, []), (rhythm, tr.get('deadStrokes', []))]:
        notes = [n.copy() for n in seq]
        parts.append(dict(tr, notes=notes, deadStrokes=dead, bars=written_bars(notes, bars)))
    # Full chord sweeps should sit behind the picked part in the tab mixer.
    parts[1]['mixerVolume'] = round(parts[0].get('mixerVolume', 85) * 0.65)
    validate(dict(score, tracks=parts))
    score['tracks'] = parts
    return True
