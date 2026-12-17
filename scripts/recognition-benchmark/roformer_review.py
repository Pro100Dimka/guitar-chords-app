"""Experimental pitch review for detected guitar exchanges, independent of XML."""

import numpy as np
from joint_roles import joint
from notation import written_bars
from stereo_roles import detect_windows, response_grid


def review(score, stereo, original, mixed, isolated, residual, *, picking=None, edge_audio=None):
    """Inputs are GTP pred and GAPS gaps on HT, guitar, lead and guitar-minus-lead."""
    if picking not in (None, 'strict', 'recurring'):
        raise ValueError('Unknown picking review mode')
    if len(score['tracks']) != 2 or not score.get('clock'):
        return
    times, ticks = response_grid(score)
    groups = detect_windows(stereo, times)
    if not groups:
        return
    confirmed = confirm_lead(score, isolated, mixed, original)
    sources = [original, mixed, isolated, residual]
    recurring(
        score,
        groups,
        times,
        ticks,
        sources,
        {tick for tick, *_ in confirmed},
    )
    joint(score, stereo, sources)
    if picking is not None:
        from repeated_picking import refine_picking

        refine_picking(score, stereo, sources, conservative=picking == 'strict')
    if edge_audio is not None:
        from phrase_edges import correct

        guitar, lead = edge_audio
        correct(score, stereo, guitar, lead, sources)


def confirm_lead(score, isolated, mixed, original):
    """Only reconsider existing melody notes, preserving the rhythm guitar."""
    if len(score['tracks']) != 2:
        return []
    rhythm, melody = score['tracks']
    occupied = {(n['tick'], n['midi']) for n in rhythm['notes']}
    tuning = melody['setup']['tuning']
    capo = melody['setup']['capo']
    changes = []

    def evidence(source, t):
        g = source['gaps']
        k = round(t * 100)
        strength = g[max(0, k - 5) : k + 6].max(0, initial=0)
        notes = source['pred']
        pitches = set(notes[np.abs(notes[:, 0] - t) < 0.07, 1]) if len(notes) else set()
        return strength, pitches

    for n in melody['notes']:
        t = n['start']
        strength, pitches = evidence(isolated, t)
        shared, candidates = evidence(mixed, t)
        base, base_candidates = evidence(original, t)
        k = int(strength.argmax())
        m = k + 21
        old = n['midi']
        if old == m or (n['tick'], m) in occupied:
            continue
        if m not in pitches or m not in candidates or m not in base_candidates:
            continue
        if old in pitches or min(strength[k], shared[k], base[k]) < 0.5:
            continue
        if any(r[k] < 2 * r[old - 21] for r in (strength, shared, base)):
            continue
        positions = [
            (len(tuning) - j, m - v - capo) for j, v in enumerate(tuning) if 0 <= m - v - capo <= 24
        ]
        if not positions:
            continue
        string, fret = min(
            positions, key=lambda pos: abs(pos[1] - n['fret']) + abs(pos[0] - n['string'])
        )
        changes.append((n['tick'], old, m))
        n.update(string=string, fret=fret, midi=m)
    return changes


def backtrack(path, last):
    """Consume every frame, even if its note is locked or missing."""
    for j in range(len(path) - 1, -1, -1):
        yield j, last
        last = path[j][last]


def recurring(score, groups, times, ticks, sources, confirmed):
    rhythm, melody = score['tracks']
    events = {n['tick']: n for n in melody['notes']}
    tuning = melody['setup']['tuning']
    capo = melody['setup']['capo']
    occupied = {(n['tick'], n['midi']) for n in rhythm['notes']}
    notes = np.arange(45, 84)
    delta = abs(notes[:, None] - notes)
    votes = {}
    for a, b in groups:
        candidate = []
        for source in sources:
            pred = source['pred']
            pred = np.asarray(pred).reshape(-1, 3)
            candidate.append(
                np.array(
                    [np.isin(notes, pred[np.abs(pred[:, 0] - t) < 0.07, 1]) for t in times[a:b]]
                )
            )
        votes[a] = np.mean(candidate, axis=0)
    for a, b in groups:
        peers = [votes[u] for u, v in groups if v - u == b - a and abs(u - a) <= 8 * (b - a)]
        if len(peers) < 3:
            continue
        mean = np.mean(peers, axis=0)
        state = np.zeros(len(notes))
        path = []
        for row in mean:
            # Prefer movement between adjacent strings, not repeated notes from bleed.
            cost = 0.045 * abs(delta - 5) + 0.25 * (delta == 0)
            v = state[:, None] - cost
            path.append(v.argmax(0))
            state = v.max(0) + row
        for j, k in backtrack(path, state.argmax()):
            n = events.get(ticks[a + j])
            m = int(notes[k])
            if not n or n['tick'] in confirmed or not 45 <= n['midi'] < 84:
                continue
            if (
                votes[a][j, k] > votes[a][j, n['midi'] - 45]
                and mean[j, k] > mean[j, n['midi'] - 45]
                and m != n['midi']
                and votes[a][j, k] >= 0.5
                and mean[j, k] >= 0.4
                and (n['tick'], m) not in occupied
            ):
                pos = [
                    (len(tuning) - u, m - f - capo)
                    for u, f in enumerate(tuning)
                    if 0 <= m - f - capo <= 24
                ]
                if not pos:
                    continue
                string, fret = min(
                    pos, key=lambda x: abs(x[1] - n['fret']) + abs(x[0] - n['string'])
                )

                n.update(string=string, fret=fret, midi=m)
    melody['bars'] = written_bars(melody['notes'], score['clock']['bars'])
