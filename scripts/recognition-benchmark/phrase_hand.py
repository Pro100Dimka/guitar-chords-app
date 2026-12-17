"""Fretboard priors from repeated, transposable chord shapes."""

import itertools
from collections import defaultdict

from fretboard import hand
from string_sweep import positions


def units(batches):
    # Group consecutive single picks when a hand could sustain them together.
    i = 0
    while i < len(batches):
        j = i + 1
        if len(batches[i]) == 1:
            while (
                j < len(batches)
                and len(batches[j]) == 1
                and j - i < 4
                and batches[j][0]['start'] - batches[i][0]['start'] < 1.0
                and batches[j][0]['midi'] >= batches[i][0]['midi']
            ):
                j += 1
        yield i, j
        i = j


def phrase_shapes(batches, setup):
    tuning, capo = tuple(setup['tuning']), setup['capo']
    result = [{} for _ in batches]
    phrases = []
    families = defaultdict(set)
    for i, j in units(batches):
        notes = tuple(sorted({n['midi'] for batch in batches[i:j] for n in batch}))
        if len(notes) < 2:
            continue
        candidates = positions(notes, tuning, capo)
        if not candidates:
            continue
        family = tuple(m - notes[0] for m in notes)
        families[family].add(notes[0])
        phrases.append((i, j, family, candidates))
    states = [(0.0, None, None)]
    last = -10.0
    for i, j, family, candidates in phrases:
        t = batches[i][0]['start']
        moving = len(families[family]) > 1
        options = []
        for shape, cost in candidates:
            active = [s for s, f in enumerate(shape) if f >= 0]
            frets = [shape[s] for s in active]
            gap = active[-1] - active[0] + 1 - len(active)
            cost += 0.3 * gap + 0.1 * (max(frets) - min(frets))
            if moving and 0 in frets:
                cost += 0.55
            anchor = min((f for f in frets if f), default=0)
            best = float('inf')
            for score, prev, history in states:
                value = score + cost
                if prev and t - last < 1.0:
                    old, pos = prev
                    if pos and anchor:
                        value += 0.08 * abs(pos - anchor)
                    value += 0.12 * sum((a >= 0) != (b >= 0) for a, b in zip(shape, old))
                    if all(
                        (a < 0 and b < 0) or (a >= 0 and b >= 0 and a - pos == b - anchor)
                        for a, b in zip(old, shape)
                    ):
                        value -= 0.1
                if value < best:
                    best, path = value, history
            options.append((best, (shape, anchor), (path, i, j, shape)))
        states = sorted(options, key=lambda row: row[0])[:12]
        last = batches[j - 1][0]['start']
    path = states[0][2]
    while path:
        path, i, j, shape = path
        for k in range(i, j):
            result[k] = {tuning[s] + capo + f: (6 - s, f) for s, f in enumerate(shape) if f >= 0}
    return result


def picking_ticks(batches):
    """Find returning single-note figures, including descending arpeggios."""
    picked = set()
    for i in range(len(batches) - 3):
        window = batches[i : i + 4]
        if any(len(g) != 1 for g in window):
            continue
        notes = [g[0] for g in window]
        if any(b['start'] - a['start'] > 0.6 for a, b in itertools.pairwise(notes)):
            continue
        pitches = [n['midi'] for n in notes]
        if max(pitches) - min(pitches) < 5:
            continue
        rises = [b > a for a, b in itertools.pairwise(pitches) if b != a]
        if (
            any(rises)
            and not all(rises)
            and (len(set(pitches)) < 4 or any('letRing' in n['techniques'] for n in notes))
        ):
            picked.update(n['tick'] for n in notes)
    return picked


def revoice_picks(track):
    """Revisit only arpeggios after the strum and pitch decisions are final."""
    return revoice(track, None, picks=True)


def revoice(track, strokes, *, picks=False):
    groups = defaultdict(list)
    for n in track['notes']:
        groups[n['tick']].append(n)
    batches = [groups[k] for k in sorted(groups)]
    setup = track['setup']
    # Avoid changing either end of a slide, pull-off or other string technique.
    locked = set()
    previous = {}
    for n in track['notes']:
        s = n['string']
        if set(n['techniques']) - {'letRing'}:
            locked.add(n['tick'])
            if s in previous:
                locked.add(previous[s]['tick'])
        if s in previous and set(previous[s]['techniques']) - {'letRing'}:
            locked.add(n['tick'])
        previous[s] = n
    eligible = picking_ticks(batches) if picks else set()
    for i, g in enumerate(batches):
        if picks:
            if g[0]['tick'] not in eligible:
                locked.add(g[0]['tick'])
            continue
        t = g[0]['start']
        near = batches[max(0, i - 5) : i + 6]
        j = round(t * 100)
        peak = strokes[max(0, j - 5) : j + 6].max(axis=0)
        if (
            len(g) < 2
            or max(peak[:2]) < 0.3
            or peak[2] > max(peak[:2])
            or sum(len(b) >= 2 and abs(b[0]['start'] - t) < 1.5 for b in near) < 3
        ):
            locked.add(g[0]['tick'])
    if all(g[0]['tick'] in locked for g in batches):
        return set()
    hints = phrase_shapes(batches, setup)
    start = 0
    tail = 0.0
    written = 0
    changed = set()
    for end in range(1, len(batches) + 1):
        tail = max(tail, max(n['end'] for n in batches[end - 1]))
        written = max(written, max(n['tick'] + n['ticks'] for n in batches[end - 1]))
        if end == len(batches) or (
            batches[end][0]['start'] >= tail
            and batches[end][0]['tick'] >= written
            and batches[end][0]['start'] - batches[end - 1][0]['start'] >= 1.0
        ):
            segment = batches[start:end]
            if len(segment) >= 3:
                assign(segment, setup, locked, hints[start:end], changed)
            start = end
    return changed


def assign(batches, setup, locked, hints, changed):
    """Select compatible placements while preserving sounding and written tails."""
    if not any(hints):
        return
    last = None
    tuning = tuple(setup['tuning'])
    states = [(0.0, {}, 0, None, True)]
    for g, hint in zip(batches, hints):
        g = sorted(g, key=lambda n: n['start'])
        t, tick = g[0]['start'], g[0]['tick']
        current = tuple((n['string'], n['fret']) for n in g)
        pitches = tuple(sorted(n['midi'] for n in g))
        choices = {current}
        if tick not in locked and len(set(pitches)) == len(g):
            for shape, _ in positions(pitches, tuning, setup['capo']):
                slots = {
                    tuning[s] + setup['capo'] + f: (6 - s, f) for s, f in enumerate(shape) if f >= 0
                }
                choices.add(tuple(slots[n['midi']] for n in g))
        options = {}
        for choice in sorted(choices):
            cost = sum(
                0.08 * (old != new) + (hint.get(n['midi'], new) != new)
                for n, old, new in zip(g, current, choice)
            )
            anchor = min((f for s, f in choice if f), default=0)
            for score, active, pos, path, original in states:
                held = {s: n for s, n in active.items() if n[0] > t or n[1] > tick}
                for n, (s, f) in zip(g, choice):
                    if s in held and (held[s][0] > n['start'] or held[s][1] > tick):
                        break
                    held[s] = (
                        n['end'],
                        tick + n['ticks'],
                        f if 'tapping?' not in n['techniques'] else -1,
                    )
                    if not hand(
                        tuple(
                            held[k][2] if k in held and held[k][0] > n['start'] else -1
                            for k in range(6, 0, -1)
                        )
                    ):
                        break
                else:
                    move = abs(pos - anchor) if pos and anchor else 0
                    # A change of hand position between rapid strokes is
                    # more costly than a reach within the current grip.
                    elapsed = max(0.0, t - last) if last is not None else 1.0
                    value = score + cost + 0.12 * move + 0.6 * max(0.0, move - 2 - 8 * elapsed)
                    unchanged = original and choice == current
                    key = (tuple(sorted(held.items())), anchor or pos, unchanged)
                    if key not in options or options[key][0] > value:
                        options[key] = value, held, anchor or pos, (path, g, choice), unchanged
        last = t
        # Always retain the original feasible path as a fallback.
        ranked = sorted(options.values(), key=lambda s: s[0])
        states = ranked[:12] + [s for s in ranked[12:] if s[-1]]
    path = states[0][3]
    while path:
        path, g, choice = path
        for n, (s, f) in zip(g, choice):
            if n['string'] != s:
                changed.add(n['tick'])
                n['string'], n['fret'] = s, f
