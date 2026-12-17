"""Experimental recurring picking patterns on a previously separated lead."""

from itertools import product

import numpy as np
from fretboard import RATE
from joint_roles import collect, positions
from notation import written_bars
from stereo_roles import detect_windows, response_grid


def runs(groups, votes, times, sources, setup):
    """Find common adjacent-string sweeps starting at a shared onset peak."""
    available = positions(setup)
    for a, b in groups:
        peers = [u for u, v in groups if v - u == b - a and abs(u - a) <= 8 * (b - a)]
        if len(peers) < 3:
            continue
        activity = np.stack([votes[u : u + b - a] for u in peers])
        support = activity.max(3).mean(0)
        confidence = activity.mean((0, 3))
        candidates = []
        for j in range(b - a - 2):
            attacks = []
            for u in peers:
                k = round(times[u + j] * 100)
                attacks.append(
                    np.mean(
                        [src['gaps'][max(0, k - 5) : k + 6].max(0, initial=0) for src in sources], 0
                    )
                )
            attack = np.mean(attacks, 0)
            anchor = int(attack.argmax()) + 21
            if attack.max() < 0.2 or confidence[j, anchor] < 0.5:
                continue
            choices = [
                [
                    pos
                    for pos in available
                    if support[j + h, pos[0]] >= 2 / 3 and (h or pos[0] == anchor)
                ]
                for h in range(3)
            ]
            for line in product(*choices):
                pitches, strings, frets = zip(*line)
                step = strings[1] - strings[0]
                if abs(step) != 1 or strings[2] - strings[1] != step:
                    continue
                if not all(2 <= (pitches[h] - pitches[h + 1]) * step <= 8 for h in range(2)):
                    continue
                pressed = [f for f in frets if f]
                if pressed and max(pressed) - min(pressed) > 3:
                    continue
                witnessed = np.stack(
                    [activity[:, j + h, m, :].max(1) for h, m in enumerate(pitches)]
                )
                if witnessed.min(0).sum() < 2:
                    continue
                score = (
                    attack.max()
                    + witnessed.mean()
                    + np.mean([confidence[j + h, m] for h, m in enumerate(pitches)])
                    - 0.01 * sum(frets)
                )
                candidates.append((score, j, line))
        used = set()
        # Prefer complete, well-supported shapes over overlapping fragments.
        for _, j, line in sorted(candidates, reverse=True):
            if used.intersection(range(j, j + 3)):
                continue
            used.update(range(j, j + 3))
            yield a + j, line


def apply_runs(score, groups, times, ticks, sources, votes, minimum):
    rhythm, melody = score['tracks']
    occupied = {(n['tick'], n['midi']) for n in rhythm['notes']}
    events = {n['tick']: n for n in melody['notes']}
    changes = []
    for start, line in runs(groups, votes, times, sources, melody['setup']):
        # A phrase can disambiguate an existing pickup, never create one.
        supported = []
        for j, (m, string, fret) in enumerate(line):
            i = start + j
            n = events.get(ticks[i])
            if n and votes[i, m].sum() >= minimum and (ticks[i], m) not in occupied:
                supported.append((n, m, string, fret))
        if len(supported) < 2 or not any(n['midi'] != m for n, m, _, _ in supported):
            continue
        for n, m, string, fret in supported:
            if n['midi'] != m:
                changes.append((n['tick'], n['midi'], m))
            n.update(midi=m, string=string, fret=fret)
    return changes


def carry(stereo, t, m):
    # Compare the fundamental and first two harmonics across the hand-off.
    bins = np.rint(440 * 2 ** ((m - 69) / 12) * np.arange(1, 4) * 8192 / RATE).astype(int)
    if bins[-1] >= 4096:
        return False

    def level(at):
        k = round(at * RATE)
        y = stereo[k : k + 2048]
        if k < 0 or len(y) < 2048:
            return None
        z = np.fft.rfft(y * np.hanning(2048)[:, None], 8192, axis=0)
        return np.linalg.norm(z[bins], axis=1)

    prior = level(t - 0.135)
    now = level(t)
    if prior is None or now is None:
        return False
    return (
        prior[0] > 1.0e-5
        and now[0] < 1.15 * prior[0]
        and np.linalg.norm(now) < 1.2 * np.linalg.norm(prior)
    )


def handoff(score, stereo, groups, times, ticks, sources, votes):
    rhythm, melody = score['tracks']
    step = score['clock']['pulseTicks'] // 2
    remove = set()
    by_tick = {n['tick']: n for n in melody['notes']}
    for a, _ in groups:
        tick = ticks[a]
        n = by_tick.get(tick)
        if not n or tick - step in by_tick:
            continue
        m = n['midi']
        if not 21 <= m <= 108 or votes[a, m, 2]:
            continue
        if not any(
            note['midi'] == m and 0 < tick - note['tick'] <= step for note in rhythm['notes']
        ):
            continue
        k = round(times[a] * 100)
        if any(src['gaps'][max(0, k - 5) : k + 6, m - 21].max(initial=0) > 0.15 for src in sources):
            continue
        if carry(stereo, times[a], m):
            remove.add(tick)
    if remove and len(remove) < len(melody['notes']):
        melody['notes'] = [n for n in melody['notes'] if n['tick'] not in remove]
        return remove
    return set()


def refine_picking(score, stereo, sources, *, conservative=False):
    if len(score['tracks']) != 2 or stereo is None or not score.get('clock'):
        return
    times, ticks = response_grid(score)
    if not len(times):
        return
    groups = detect_windows(stereo, times)
    if len(groups) < 3:
        return
    votes = collect(sources, times)
    removed = handoff(score, stereo, groups, times, ticks, sources, votes)
    changes = apply_runs(score, groups, times, ticks, sources, votes, 2 if conservative else 1)
    if changes or removed:
        melody = score['tracks'][1]
        melody['bars'] = written_bars(melody['notes'], score['clock']['bars'])
