"""Keep a foreground voice playable while returning chord tones to the backing."""

import itertools

import numpy as np
from playing_position import placements


def restore_backing(rows, route, pulse):
    """Return corroborated chord tones before estimating either hand's releases."""
    if not any(a and len(b) > 1 for a, b in route):
        return route
    tunings = [
        (min([40] + [pair[i][0] for pair in route if pair[i]]), 45, 50, 55, 59, 64)
        for i in (0, 1)
    ]
    result = list(route)
    for i, ((t, _, _), (low, high)) in enumerate(zip(rows, route, strict=True)):
        if not low or len(high) < 2:
            continue
        near = [
            j
            for j in range(max(0, i - 24), min(i + 25, len(rows)))
            if j != i and abs(rows[j][0] - t) <= 3 * pulse
        ]
        base = set(low)
        top = high[-1]
        eligible = []
        for p in high[:-1]:
            if (
                sum(
                    p in route[j][0] and bool(base.intersection(route[j][0]))
                    for j in near
                )
                < 2
            ):
                continue
            if any(follows_line(p, top, route[j][1]) for j in near):
                continue
            eligible.append(p)
        for count in range(len(eligible), 0, -1):
            options = []
            for group in itertools.combinations(eligible, count):
                rhythm = sorted([*low, *group])
                melody = [q for q in high if q not in group]
                if placements(tuple(rhythm), tunings[0], 0) and placements(
                    tuple(melody), tunings[1], 0
                ):
                    options.append((top - melody[0], rhythm, melody))
            if options:
                _, a, b = min(options)
                result[i] = (a, b)
                break
    return result


def follows_line(p, top, notes):
    """Preserve repeated pitches and voices moving in parallel thirds or sixths."""
    if p in notes:
        return True
    if len(notes) < 2:
        return False
    q = notes[-1]
    return any(
        (p - n) * (top - q) > 0 and abs((top - p) - (q - n)) <= 1 for n in notes[:-1]
    )


def transfer(notes, eligible, time, base, held, tunings):
    """Move the largest playable subset, preserving at least one melody note."""
    options = [n for n in notes if n[2] in eligible and n[1] - time >= 0.055]
    for count in range(min(len(options), 6 - len(base)), 0, -1):
        candidates = []
        for group in itertools.combinations(options, count):
            moving = {n[2] for n in group}
            if len(moving) != count or moving & base:
                continue
            rhythm = tuple(sorted(base | moving))
            lead = tuple(sorted(held | {n[2] for n in notes if n not in group}))
            if (
                not lead
                or not placements(rhythm, tunings[0], 0)
                or not placements(lead, tunings[1], 0)
            ):
                continue
            candidates.append((lead[-1] - lead[0], group))
        if candidates:
            return min(candidates)[1]
    return ()


def separate_grips(parts, *, foreground=()):
    """Redistribute lower strings around an independently tracked sustain."""
    if not foreground or not all(parts):
        return parts
    low, high = parts
    tunings = [(min(40, min(x[2] for x in part)), 45, 50, 55, 59, 64) for part in parts]
    chords = {t: list(g) for t, g in itertools.groupby(sorted(low), key=lambda x: x[0])}
    times = np.array(list(chords))
    lines = [
        (t, list(g)) for t, g in itertools.groupby(sorted(high), key=lambda x: x[0])
    ]
    out = []
    for t, notes in lines:
        if len(notes) == 1:
            out.extend(notes)
            continue
        k = times.searchsorted(t)
        u = min(times[max(0, k - 1) : k + 1], key=lambda s: abs(s - t))
        if abs(t - u) > 0.06001:
            out.extend(notes)
            continue
        base = {n[2] for n in chords[u]}
        keys = {n[2] for n in notes}
        if keys & base:
            out.extend(notes)
            continue
        # A separately tracked sustained pitch keeps the top voice even if
        # no new attack from that string occurs at the current chord.
        held = {p for start, end, p, _ in foreground if start <= t < end}
        if not held:
            out.extend(notes)
            continue
        eligible = {p for p in keys if p < min(held)}
        new = transfer(notes, eligible, u, base, held, tunings)
        out.extend(n for n in notes if n not in new)
        chords[u].extend((float(u), e, p, v) for _, e, p, v in new)
    return sorted(n for g in chords.values() for n in g), sorted(out)
