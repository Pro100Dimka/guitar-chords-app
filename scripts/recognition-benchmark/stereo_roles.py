"""Optional stereo role analysis for a single mixed guitar stem."""

from itertools import groupby

import numpy as np
from fretboard import RATE, STANDARD
from notation import written_bars
from playing_position import arrange
from score import validate


def regions(stereo, starts):
    # Distinguish a persistent centre line from a wide guitar dropping out.
    mid, side = [], []
    for t in starts:
        k = max(0, round(t * RATE))
        y = stereo[k : k + 2000]
        mid.append(np.linalg.norm(y[:, 0] + y[:, 1]))
        side.append(np.linalg.norm(y[:, 0] - y[:, 1]))
    mid = np.asarray(mid)
    side = np.asarray(side)
    floor = max(1e-6, 0.18 * np.percentile(mid, 90))
    wide = max(1e-6, np.percentile(side, 90))
    clear = (mid > floor) & (side < 0.55 * mid) & (side < 0.32 * wide)
    heavy = (side > 0.55 * wide) & (side > 0.8 * mid)
    # A mono recording and a global stereo effect provide no role boundary.
    keys = []
    for i in np.flatnonzero(clear):
        if i and clear[i - 1]:
            continue
        if heavy[max(0, i - 6) : i].sum() < 2 or clear[i : i + 6].sum() < 4:
            continue
        stop = i
        while (
            stop < len(clear)
            and not heavy[stop]
            and (clear[stop : stop + 4].any() or side[stop] < 0.4 * wide)
        ):
            if starts[stop] - starts[i] > 5 or mid[stop] < 0.4 * floor:
                break
            stop += 1
        if stop - i >= 4 and heavy[stop : stop + 6].sum() >= 2 and (not keys or keys[-1][1] < i):
            keys.append((i, stop))
    if len(keys) < 2:
        return []
    # A shorter answer can enter while the wide part is still fading.
    # Require a nearby, already isolated phrase and a local drop in side energy.
    extra = []
    for i in range(2, len(starts) - 2):
        if not any(0 < starts[i] - starts[b - 1] < 5 for _, b in keys):
            continue
        if any(a <= i < b for a, b in keys + extra):
            continue
        prev = np.median(side[i - 2 : i])
        if prev < 0.55 * wide or side[i] > 0.58 * prev or mid[i] < floor:
            continue
        stop = i
        while (
            stop < len(starts)
            and side[stop] < 0.78 * prev
            and mid[stop] > floor
            and mid[stop] > side[stop]
        ):
            if any(a <= stop < b for a, b in keys) or starts[stop] - starts[i] > 3:
                break
            stop += 1
        if stop - i >= 3:
            extra.append((i, stop))
    return sorted(keys + extra)


def lead_pitch(stereo, t, votes, gaps):
    # Harmonic salience with a penalty for partials already ringing.
    notes = np.arange(45, 84)
    bins = np.rint(440 * 2 ** ((notes - 69) / 12)[:, None] * np.arange(1, 5) * 8192 / RATE).astype(
        int
    )

    def spec(k):
        a = stereo[max(k, 0) : max(0, k + 2240)]
        if len(a) < 600:
            return np.zeros_like(bins, dtype=float)
        mid = a[:, 0] + a[:, 1]
        side = a[:, 0] - a[:, 1]
        window = np.hanning(len(a))
        m = abs(np.fft.rfft(mid * window, 8192)[bins])
        w = abs(np.fft.rfft(side * window, 8192)[bins])
        return np.maximum(0.2 * m, m - 0.65 * w)

    k = round(t * RATE)
    after = spec(k)
    before = spec(k - 2240)
    fresh = np.maximum(0, after - 0.85 * before)
    value = fresh + 0.18 * after
    score = value[:, 0] ** 0.65 * (0.1 * value[:, 0] + value[:, 1:].sum(1)) ** 0.35
    for j in range(12, len(score)):
        if after[j - 12, 0] > 0.22 * after[j, 0]:
            score[j] *= 0.45
    score *= np.where(np.isin(notes, list(votes)), 1, 0.2)
    frame = round(t * 100)
    window = gaps[max(0, frame - 5) : frame + 6]
    if len(window):
        onset = window[:, notes - 21].max(0)
        score = score / (score.max() + 1e-7) + 1.5 * onset
    return score


def melody_path(frames):
    """Prefer continuous voice leading over unsupported octave jumps."""
    notes = np.arange(45, 84)
    jump = np.abs(notes[:, None] - notes)
    penalty = 0.035 * jump + 0.105 * np.maximum(jump - 7, 0)
    state = np.zeros(len(notes))
    path = []
    for frame in frames:
        choices = state[:, None] - penalty
        path.append(choices.argmax(0))
        state = choices.max(0) + frame
    i = state.argmax()
    pitches = []
    for row in reversed(path):
        pitches.append(int(notes[i]))
        i = row[i]
    return pitches[::-1]


def separate_roles(score, stereo, predictions, gaps):
    """Reassign exclusive passages only. No simultaneous doubling."""
    if len(score['tracks']) != 1 or stereo is None:
        return []
    rhythm = score['tracks'][0]
    groups = [
        list(g)
        for _, g in groupby(
            (n for n in rhythm['notes'] if n.get('arranged')), key=lambda n: n['tick']
        )
    ]
    if len(groups) < 8:
        return []
    starts = np.array([g[0]['start'] for g in groups])
    spans = regions(stereo, starts)
    if not spans:
        return []
    votes = [set() for _ in starts]
    for at, m, *_ in predictions:
        i = np.searchsorted(starts, at)
        if i and (i == len(starts) or at - starts[i - 1] < starts[i] - at):
            i -= 1
        if abs(at - starts[i]) < 0.065:
            votes[i].add(int(m))
    melody = []
    accepted = 0
    moved = set()
    for a, b in spans:
        if np.max(np.diff(starts[a:b])) > 0.65:
            continue
        pitches = melody_path([lead_pitch(stereo, starts[i], votes[i], gaps) for i in range(a, b)])
        if len(set(pitches)) < min(3, len(pitches) - 1):
            continue
        accepted += 1
        for i, m in enumerate(pitches, a):
            n = groups[i][0].copy()
            string, fret = min(
                ((6 - j, m - v) for j, v in enumerate(STANDARD) if 0 <= m - v <= 24),
                key=lambda v: v[1],
            )
            n.update(string=string, fret=fret, midi=m, kind='single')
            melody.append(n)
            moved.add(n['tick'])
    if accepted < 2:
        return []
    bars = score['clock']['bars']
    lead = {
        'setup': {'tuning': list(STANDARD), 'capo': 0},
        'notes': melody,
        'alternatives': [],
        'candidates': [],
    }
    arrange(lead, [b['tick'] for b in bars])
    rhythm['notes'] = [n for n in rhythm['notes'] if n['tick'] not in moved]
    for track in (lead, rhythm):
        track['bars'] = written_bars(track['notes'], bars)
    score['tracks'].append(lead)
    validate(score)
    return sorted(moved)
