"""Experimental constrained assignment for two overlapping guitar voices."""

import numpy as np
from notation import written_bars
from stereo_roles import detect_windows, response_grid


def positions(setup):
    return [
        (pitch + setup['capo'] + fret, len(setup['tuning']) - j, fret)
        for j, pitch in enumerate(setup['tuning'])
        for fret in range(25)
        if 21 <= pitch + setup['capo'] + fret <= 108
    ]


def collect(sources, times):
    # Allocate a prediction to its nearest grid point once.
    result = np.zeros((len(times), 128, len(sources)))
    if len(times) == 0:
        return result
    for j, source in enumerate(sources):
        for start, pitch, _ in source['pred']:
            i = np.searchsorted(times, start)
            if i == len(times) or (i and start - times[i - 1] < times[i] - start):
                i -= 1
            if abs(times[i] - start) < 0.07 and 0 <= pitch < 128:
                result[i, int(pitch), j] = 1
    return result


def context(rhythm, ticks):
    # Accepted attacks are locked. A lingering chord is only a competing
    # explanation, never an instruction to insert a note in either track.
    held = np.zeros((len(ticks), 128))
    occupied = set()
    for n in rhythm['notes']:
        t = n['tick']
        m = n['midi']
        occupied.add((t, m))
        a = ticks.searchsorted(t)
        b = ticks.searchsorted(t + n['ticks'])
        held[a:b, m] = 1
    return occupied, held


def allocations(local, held):
    # The first part can be resting, holding an old note, or strumming.
    # Test latent bass/string anchors, including a rest, against each melody.
    other = np.flatnonzero(local.any(1))
    rhythm = local[:, 3]
    options = [(-1, 0.0)]
    for m in other:
        score = (
            0.35 * held[m] + 0.22 * rhythm[m] + 0.1 * local[m, :2].sum() - 0.25 * local[m, 2] - 0.2
        )
        options.append((m, score))
    return options


def path(rows):
    # Viterbi over (lead pitch, string, fret) with competing rhythm evidence.
    state = np.zeros(1)
    history = []
    last = None
    for choices in rows:
        points = np.array([c[:4] for c in choices])
        if last is None:
            cost = np.zeros((1, len(points)))
        else:
            pitch, string, fret, anchor = abs(last[:, None, :] - points[None, :, :]).transpose(
                2, 0, 1
            )
            cost = (
                0.015 * np.minimum(8, anchor)
                + 0.08 * np.maximum(0, string - 1)
                + 0.05 * fret
                + 0.22 * (string == 0)
                + 0.38 * (pitch == 0)
            )
        values = state[:, None] - cost
        history.append(values.argmax(0))
        state = values.max(0) + np.array([c[4] for c in choices])
        last = points
    k = state.argmax()
    route = []
    for choices, back in zip(reversed(rows), reversed(history)):
        route.append(choices[k])
        k = back[k]
    return route[::-1]


def joint(score, stereo, sources):
    """Refine an existing response without moving or duplicating a rhythm attack.

    Inputs in order: original guitar, RoFormer guitar, lead, residual.
    Only the candidate sets are inputs. No reference or song identifiers.
    """
    if len(score['tracks']) != 2 or not score.get('clock') or stereo is None:
        return []
    times, ticks = response_grid(score)
    if not len(times):
        return []
    groups = detect_windows(stereo, times)
    if not groups:
        return []
    rhythm, melody = score['tracks']
    occupied, held = context(rhythm, ticks)
    votes = collect(sources, times)
    events = {n['tick']: n for n in melody['notes']}
    possible = positions(melody['setup'])
    changed = []
    for a, b in groups:
        peers = [votes[u:v] for u, v in groups if v - u == b - a and abs(u - a) <= 8 * (b - a)]
        if len(peers) < 2:
            continue
        recurring = np.mean(np.max(peers, axis=-1), axis=0)
        rows = []
        notes = []
        for j in range(a, b):
            n = events.get(ticks[j])
            if n is None:
                continue
            notes.append(n)
            local = votes[j]
            lead = local[:, 2]
            rhythm_support = local[:, 3]
            strength = (
                0.45 * local.mean(1)
                + 0.55 * recurring[j - a]
                + 0.15 * lead
                - 0.25 * held[j] * rhythm_support
            )
            choices = []
            anchors = allocations(local, held[j])
            frame = round(times[j] * 100)
            attack = np.array(
                [
                    src['gaps'][max(0, frame - 5) : frame + 6].max(0, initial=0)
                    for src in sources[:2]
                ]
            )
            for m, string, fret in possible:
                current = m == n['midi']
                if not current:
                    old = n['midi']
                    if not 21 <= old <= 108:
                        continue
                    if (ticks[j], m) in occupied or not local[m, :2].all():
                        continue
                    if local[m].sum() < local[old].sum():
                        continue

                    if local[old, 3] and not local[old, 0]:
                        continue
                    if np.all(attack[:, old - 21] > 0.5) and not np.all(attack[:, m - 21] > 0.5):
                        continue
                    if local[old, 2] and not local[m, 2] and local[m].sum() <= local[old].sum():
                        continue
                if current and (string != n['string'] or fret != n['fret']):
                    continue
                value = strength[m] + 0.1 * current - 0.025 * fret
                for anchor, support in anchors:
                    if anchor != m:
                        choices.append((m, string, fret, anchor, value + support))
            if not choices:
                break
            rows.append(choices)
        if not rows or len(rows) != len(notes):
            continue
        for n, (m, string, fret, _, _) in zip(notes, path(rows)):
            if m != n['midi']:
                changed.append((n['tick'], n['midi'], m))
                n.update(midi=m, string=string, fret=fret)
    changed.extend(
        motif(
            groups,
            times,
            ticks,
            sources,
            votes,
            occupied,
            events,
            possible,
            {tick for tick, *_ in changed},
        )
    )
    if changed:
        melody['bars'] = written_bars(melody['notes'], score['clock']['bars'])
    return changed


def motif(groups, times, ticks, sources, votes, occupied, events, possible, locked):
    """Only resolve remaining ambiguities if independent phrases agree."""
    changes = []
    for a, b in groups:
        peers = [u for u, v in groups if v - u == b - a and abs(u - a) <= 8 * (b - a)]
        if len(peers) < 3:
            continue
        v = np.stack([votes[u : u + b - a] for u in peers])
        active = v.max(3).mean(0)
        agreement = v.mean((0, 3))
        rows = []
        for j, row in enumerate(active):
            choices = []
            for m, string, fret in possible:
                if row[m] < 0.5:
                    continue
                strength = 0.5 * row[m] + 0.5 * agreement[j, m] - 0.025 * fret
                choices.append((m, string, fret, -1, strength))
            if not choices:
                break
            rows.append(choices)
        if len(rows) != b - a:
            continue
        for j, (m, string, fret, _, _) in enumerate(path(rows)):
            tick = ticks[a + j]
            n = events.get(tick)
            if tick in locked or not n or n['midi'] == m or (tick, m) in occupied:
                continue
            old = n['midi']
            if not 21 <= old <= 108:
                continue
            if active[j, m] < 0.75 or votes[a + j, m].sum() < 2:
                continue
            if active[j, m] <= active[j, old]:
                continue
            if votes[a + j, old, 3] and not votes[a + j, old, 0]:
                continue
            frame = round(times[a + j] * 100)
            if any(
                events.get(ticks[h], {}).get('midi') == m
                for h in (a + j - 1, a + j + 1)
                if a <= h < b
            ):
                continue
            if all(
                src['gaps'][max(0, frame - 5) : frame + 6, old - 21].max(initial=0) > 0.5
                for src in sources[:2]
            ):
                continue
            changes.append((n['tick'], old, m))
            n.update(midi=m, string=string, fret=fret)
    return changes
