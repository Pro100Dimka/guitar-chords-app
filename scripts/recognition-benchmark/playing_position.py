"""Standard-first playable edition of an already decoded guitar part."""

from collections import Counter, defaultdict
from functools import lru_cache
from itertools import pairwise, product

from fretboard import STANDARD, hand


@lru_cache(maxsize=4096)
def placements(pitches, tuning, capo):
    if len(pitches) > 6:
        return ()
    # Include string crossings (e.g. an open treble under a fretted melody).
    options = [
        [(6 - j, m - p - capo) for j, p in enumerate(tuning) if 0 <= m - p - capo <= 24 - capo]
        for m in pitches
    ]
    out = []
    for row in product(*options):
        if len({s for s, _ in row}) != len(row):
            continue
        frets = [-1] * 6
        for s, f in row:
            frets[6 - s] = f
        if hand(tuple(frets)):
            out.append(row)
    return tuple(out)


def transitions(notes, ids, choice, recent, now):
    """Keep a repeated figure on the same strings even after acoustic release."""
    cost = 0.0
    for i, (s, f) in zip(ids, choice):
        m = notes[i]['midi']
        for old, string, fret, t, _ in recent:
            if now - t > 1.8:
                break
            if old == m:
                if s != string:
                    cost += 1.65
                break
    anchor = min((f for s, f in choice if f), default=0)
    if anchor and recent:
        old_anchor = next((a for _, _, _, t, a in recent if a and now - t < 0.6), 0)
        if old_anchor:
            cost += 0.42 * max(0, abs(anchor - old_anchor) - 2)
    if len(ids) == 1:
        s, f = choice[0]
        for k, (old, string, fret, t, _) in enumerate(recent[:4]):
            if now - t > 0.95:
                break
            if k == 0:
                cost += 0.06 * max(0, abs(s - string) - 1)
                if s == string and old != notes[ids[0]]['midi']:
                    cost += 0.18
            if fret and f:
                distance = abs(fret - f)
                cost += (0.11 * distance + 0.32 * max(0, distance - 2) ** 2) / (k + 1)
    return cost


def plan(notes, tuning, capo, *, scored=False, hints=None):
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
    states = [(0.0, {}, 0, None, ())]
    previous = -10.0
    for tick, ids in sorted(groups.items()):
        ids.sort(key=lambda i: notes[i]['midi'])
        pitches = tuple(notes[i]['midi'] for i in ids)
        original = tuple((notes[i]['string'], notes[i]['fret']) for i in ids)
        choices = set(placements(pitches, tuning, capo))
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
            crossings = sum(a < b for a, b in pairwise(strings))
            gaps = max(strings) - min(strings) + 1 - len(ids)
            missed = sum(hints.get(i, slot) != slot for i, slot in zip(ids, choice)) if hints else 0
            change = sum(a != b for a, b in zip(original, choice))
            for score, active, pos, path, recent in states:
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
                        + 0.6 * missed
                        + 0.008 * change
                        + transitions(notes, ids, choice, recent, now)
                        + 0.13 * gaps
                        + 0.4 * crossings
                        + 0.04 * grip[0]
                        + 0.09 * (high - low) ** 2
                        + 0.018 * high
                        + 0.04 * max(0, high - 7)
                        + 0.05 * max(0, high - 12)
                    )
                    cost += max(0.0, 1 - elapsed) * (
                        0.4 * move + 0.6 * max(0, move - 1 - 7 * elapsed)
                    )
                    key = tuple(sorted(held.items())), anchor
                    if key not in options or cost < options[key][0]:
                        current_anchor = min((f for s, f in choice if f), default=0)
                        memory = (
                            tuple(
                                (notes[i]['midi'], s, f, now, current_anchor)
                                for i, (s, f) in zip(ids, choice)
                            )
                            + recent[:6]
                        )
                        options[key] = (cost, held, anchor, (path, ids, choice), memory)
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
    return (out, states[0][0]) if scored else out


def pattern_hints(notes, path):
    """Vote on placements of an attack in repeated three-attack figures."""
    groups = defaultdict(list)
    for i, n in enumerate(notes):
        groups[n['tick']].append(i)
    batches = [sorted(ids, key=lambda i: notes[i]['midi']) for _, ids in sorted(groups.items())]
    signatures = [tuple(notes[i]['midi'] for i in ids) for ids in batches]
    windows = defaultdict(list)
    for k in range(len(batches) - 2):
        if notes[batches[k + 2][0]]['start'] - notes[batches[k][0]]['start'] > 1.6:
            continue
        key = tuple(signatures[k : k + 3])
        windows[key].append(k)
    votes = defaultdict(Counter)
    for starts in windows.values():
        if len(starts) < 2:
            continue
        for offset in range(3):
            for indices in zip(*(batches[k + offset] for k in starts)):
                counts = Counter(path[i] for i in indices)
                for i in indices:
                    for slot, count in counts.items():
                        votes[i][slot] += count / len(indices)
    return {i: min(counts, key=lambda x: (-counts[x], x[1], x[0])) for i, counts in votes.items()}


def setups(track):
    # Prefer familiar tunings. Include the decoder's alternatives for
    # non-standard ranges and capo evidence.
    yield {'tuning': list(STANDARD), 'capo': 0}
    yield track['setup']
    for tuning in (
        (38, *STANDARD[1:]),
        tuple(n - 2 for n in STANDARD),
        tuple(n - 1 for n in STANDARD),
        (38, 45, 50, 55, 57, 62),
    ):
        yield {'tuning': list(tuning), 'capo': 0}
    yield from track.get('alternatives', ())


def arrange(track):
    notes = track['notes']
    if not notes:
        return
    current = track['setup']
    seen = set()
    best = float('inf')
    chosen = None
    low = min(n['midi'] for n in notes)
    high = max(n['midi'] for n in notes)
    for setup in setups(track):
        key = tuple(setup['tuning']), setup['capo']
        tuning, capo = key
        if key in seen or low < tuning[0] + capo or high > tuning[-1] + 24:
            continue
        seen.add(key)
        candidate = plan(notes, *key, scored=True)
        if candidate is None:
            continue
        path, cost = candidate
        # Change tuning only for a material reduction in difficulty.
        if tuning != STANDARD or capo:
            cost += max(2.0, 0.1 * cost) + 0.005 * len(notes) * capo
        if cost < best:
            best = cost
            chosen = setup, path
    if not chosen:
        return
    setup, path = chosen
    hints = pattern_hints(notes, path)
    if hints:
        path = plan(notes, tuple(setup['tuning']), setup['capo'], hints=hints) or path
    for n, (s, f) in zip(notes, path):
        n['string'], n['fret'] = s, f
    if (setup['tuning'], setup['capo']) != (current['tuning'], current['capo']):
        track['alternatives'] = [current] + [
            x
            for x in track.get('alternatives', ())
            if (x['tuning'], x['capo']) != (setup['tuning'], setup['capo'])
        ]
        track['setup'] = setup
