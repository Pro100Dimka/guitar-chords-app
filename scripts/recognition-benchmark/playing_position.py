"""Standard-first playable edition of an already decoded guitar part."""

from bisect import bisect_right
from collections import Counter, defaultdict
from functools import lru_cache
from itertools import pairwise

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
    frets = [-1] * 6
    row = []

    def visit(index, low, high):
        if index == len(options):
            if hand(tuple(frets)):
                out.append(tuple(row))
            return
        for position in options[index]:
            string, fret = position
            if frets[6 - string] != -1:
                continue
            # Adding another note cannot narrow a stretch already ruled
            # out by fretboard.hand. Open strings do not count toward it.
            lo = min(low, fret) if fret else low
            hi = max(high, fret)
            if hi - lo > (4 if lo < 7 else 5):
                continue
            frets[6 - string] = fret
            row.append(position)
            visit(index + 1, lo, hi)
            row.pop()
            frets[6 - string] = -1

    visit(0, 25, 0)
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


def phrase_bands(notes, tuning, capo, bar_ticks, compact):
    """Find compact fret ranges that cover a whole measure including ties."""
    shift, stretch = (0.059, 0.57) if compact else (0.15, 0.35)
    sections = defaultdict(list)
    for i, n in enumerate(notes):
        sections[bisect_right(bar_ticks, n['tick'])].append(i)
    result = {}
    active = []
    paths = [(0.0, None, None)]
    for _, ids in sorted(sections.items()):
        chords = defaultdict(list)
        for i in ids:
            chords[notes[i]['tick']].append(i)
        shapes = []
        for tick, group in sorted(chords.items()):
            active = [i for i in active if notes[i]['tick'] + notes[i]['ticks'] > tick]
            active.extend(group)
            rows = placements(tuple(sorted(notes[i]['midi'] for i in active)), tuning, capo)
            if rows:
                shapes.append(rows)
        if len(shapes) < 3:
            continue
        choices = []
        for width in (2, 3):
            for low in range(1, 25 - capo - width):
                high = low + width
                cost = 0.0
                required = set()
                for rows in shapes:
                    fits = [row for row in rows if all(f == 0 or low <= f <= high for _, f in row)]
                    if not fits:
                        break
                    # If even one chord needs this open string, prefer it
                    # consistently throughout the pattern.
                    if low > 3:
                        for j in range(len(fits[0])):
                            if all(not row[j][1] for row in fits):
                                required.add(tuning[6 - fits[0][j][0]] + capo)
                    cost += min(
                        sum(0.014 * f if f else 0.14 * (low > 3) for s, f in row) for row in fits
                    )
                else:
                    base = cost / len(shapes) + stretch * width + 0.022 * low
                    prior, prev, history = min(
                        paths, key=lambda r: r[0] + shift * abs(low - (r[1] or low))
                    )
                    choices.append(
                        (
                            prior + base + shift * abs(low - (prev or low)),
                            low,
                            (history, ids, (low, high, required)),
                        )
                    )
        if choices:
            paths = choices
    history = min(paths, key=lambda r: r[0])[2]
    while history:
        history, ids, band = history
        for i in ids:
            result[i] = band
    return result


def plan(notes, tuning, capo, *, scored=False, hints=None, bands=None, strict=False):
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
            zone = bands.get(ids[0]) if bands else None
            outside = 0.0
            if zone:
                low_f, high_f, required = zone
                if strict and any(f and not low_f <= f <= high_f for _, f in choice):
                    continue
                for i, (s, f) in zip(ids, choice):
                    if (
                        f
                        and not low_f <= f <= high_f
                        or low_f > 3
                        and (f == 0) != (notes[i]['midi'] in required)
                    ):
                        outside += 6.0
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
                    # A rolled chord can release a previous fret part-way
                    # through this tick. Check the grip before that release.
                    if len(ids) > 1 and any(s in active and active[s][0] > now for s in strings):
                        partial = dict(active)
                        for i, (s, f) in sorted(
                            zip(ids, choice), key=lambda row: (notes[row[0]]['start'], row[0])
                        ):
                            t = notes[i]['start']
                            partial[s] = held[s]
                            if not hand(
                                tuple(
                                    partial[k][2] if k in partial and partial[k][0] > t else -1
                                    for k in range(6, 0, -1)
                                )
                            ):
                                break
                        else:
                            partial = None
                        if partial is not None:
                            continue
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
                        + outside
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


def select_sections(notes, original, candidate, bar_ticks):
    """Only switch paths at a bar line where no acoustic or written tie crosses."""
    sections = defaultdict(list)
    stop = 0
    end = 0.0
    previous = -1
    section = 0
    for i, n in enumerate(notes):
        bar = bisect_right(bar_ticks, n['tick'])
        if bar != previous and stop <= n['tick'] and end <= n['start']:
            section += 1
        previous = bar
        sections[section].append(i)
        end = max(end, n['end'])
        stop = max(stop, n['tick'] + n['ticks'])

    def effort(ids, path):
        grips = defaultdict(list)
        strings = defaultdict(list)
        last = {}
        total = 0
        for i in ids:
            s, f = path[i]
            n = notes[i]
            m = n['midi']
            if m in last and last[m] != s:
                total += 1
            last[m] = s
            if f:
                grips[n['tick']].append(f)
            strings[s].append(f)
        if not grips:
            return total
        frets = [x for row in grips.values() for x in row]
        total += 3 * max(0, max(frets) - min(frets) - 2)
        total += 6 * sum(max(0, abs(min(a) - min(b)) - 2) for a, b in pairwise(grips.values()))
        total += 0.35 * sum(
            max(0, abs(a - b) - 3) for row in strings.values() for a, b in pairwise(row)
        )
        return total

    # Compare alternatives across boundaries as well as inside a measure.
    paths = [(0.0, None, None)]
    for ids in sections.values():
        options = {}
        for path in (original, candidate):
            grips = {}
            for i in ids:
                _, f = path[i]
                if f:
                    t = notes[i]['tick']
                    grips[t] = (min(f, grips.get(t, (25,))[0]), notes[i]['start'])
            first = next(iter(grips.values()), None)
            last = next(reversed(grips.values()), None)
            local = effort(ids, path)
            for score, prior, history in paths:
                cost = score + local
                if first and prior:
                    dt = first[1] - prior[1]
                    cost += 6 * max(0, abs(first[0] - prior[0]) - 2) * max(0, 1 - dt)
                key = last or prior
                if key not in options or cost < options[key][0]:
                    options[key] = (cost, key, (history, ids, path))
        paths = list(options.values())
    out = original.copy()
    history = min(paths, key=lambda entry: entry[0])[2]
    while history:
        history, ids, path = history
        for i in ids:
            out[i] = path[i]
    return out


def arrange(track, bar_ticks=(), *, compact=True):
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
    if bar_ticks:
        bands = phrase_bands(notes, tuple(setup['tuning']), setup['capo'], bar_ticks, compact)
        if bands:
            candidate = plan(notes, tuple(setup['tuning']), setup['capo'], hints=hints, bands=bands)
            if candidate:
                path = select_sections(notes, path, candidate, bar_ticks)
    for n, (s, f) in zip(notes, path):
        n['string'], n['fret'] = s, f
    if (setup['tuning'], setup['capo']) != (current['tuning'], current['capo']):
        track['alternatives'] = [current] + [
            x
            for x in track.get('alternatives', ())
            if (x['tuning'], x['capo']) != (setup['tuning'], setup['capo'])
        ]
        track['setup'] = setup
