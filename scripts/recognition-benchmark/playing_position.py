"""Standard-first playable edition of an already decoded guitar part."""

from collections import defaultdict

from fretboard import STANDARD, hand
from string_sweep import positions


def plan(notes, tuning, capo):
    groups = defaultdict(list)
    locked = set()
    last = {}
    for i, n in enumerate(notes):
        groups[n['tick']].append(i)
        prev = last.get(n['string'])
        if set(n['techniques']) - {'letRing'}:
            locked.add(i)
            if prev is not None:
                locked.add(prev)
        if prev is not None and set(notes[prev]['techniques']) - {'letRing'}:
            locked.add(i)
        last[n['string']] = i
    states = [(0.0, {}, 0, None)]
    previous = -10.0
    for tick, ids in sorted(groups.items()):
        ids.sort(key=lambda i: notes[i]['midi'])
        pitches = tuple(notes[i]['midi'] for i in ids)
        original = tuple((notes[i]['string'], notes[i]['fret']) for i in ids)
        choices = {
            tuple((6 - j, f) for j, f in enumerate(shape) if f >= 0)
            for shape, _ in positions(pitches, tuning, capo)
        }
        if all(
            tuning[6 - s] + capo + f == m and 0 <= f <= 24 - capo
            for (s, f), m in zip(original, pitches)
        ):
            choices.add(original)
        now = min(notes[i]['start'] for i in ids)
        elapsed = max(0.0, now - previous)
        options = {}
        for choice in sorted(choices):
            if any(i in locked and a != b for i, a, b in zip(ids, choice, original)):
                continue
            strings = [s for s, f in choice]
            gaps = max(strings) - min(strings) + 1 - len(ids)
            change = sum(a != b for a, b in zip(original, choice))
            for score, active, pos, path in states:
                held = {s: v for s, v in active.items() if v[0] > now or v[1] > tick}
                for i, (s, f) in zip(ids, choice):
                    n = notes[i]
                    if s in held and (held[s][0] > n['start'] or held[s][1] > tick):
                        break
                    held[s] = (
                        n['end'],
                        tick + n['ticks'],
                        -1 if 'tapping?' in n['techniques'] else f,
                    )
                else:
                    shape = tuple(held[s][2] if s in held else -1 for s in range(6, 0, -1))
                    grip = hand(shape)
                    if not grip:
                        continue
                    frets = [f for f in shape if f > 0]
                    low, high = (min(frets), max(frets)) if frets else (0, 0)
                    # A four-fret reach need not move the hand. Let an open
                    # string ring without forcing the index back to fret one.
                    anchor = min(low, max(pos or low, high - 3)) if low else pos
                    move = abs(anchor - pos) if pos else 0
                    cost = (
                        score
                        + 0.04 * change
                        + 0.13 * gaps
                        + 0.04 * grip[0]
                        + 0.04 * (high - low) ** 2
                        + 0.05 * max(0, high - 12)
                    )
                    cost += max(0.0, 1 - elapsed) * (
                        0.24 * move + 0.6 * max(0, move - 1 - 7 * elapsed)
                    )
                    key = tuple(sorted(held.items())), anchor
                    if key not in options or cost < options[key][0]:
                        options[key] = (cost, held, anchor, (path, ids, choice))
        if not options:
            return None
        states = sorted(options.values(), key=lambda x: x[0])[:24]
        previous = now
    path = states[0][3]
    out = [None] * len(notes)
    while path:
        path, ids, choice = path
        for i, slot in zip(ids, choice):
            out[i] = slot
    return out


def arrange(track):
    notes = track['notes']
    if not notes:
        return
    current = track['setup']
    standard = {'tuning': list(STANDARD), 'capo': 0}
    seen = set()
    for setup in (standard, current, *track.get('alternatives', ())):
        key = tuple(setup['tuning']), setup['capo']
        if key in seen:
            continue
        seen.add(key)
        path = plan(notes, *key)
        if path is None:
            continue
        for n, (s, f) in zip(notes, path):
            n['string'], n['fret'] = s, f
        if key != (tuple(current['tuning']), current['capo']):
            track['alternatives'] = [current] + [
                x for x in track.get('alternatives', ()) if (tuple(x['tuning']), x['capo']) != key
            ]
            track['setup'] = setup
        return
