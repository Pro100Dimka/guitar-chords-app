"""Fretboard constraints for live note comparisons. No reference tabs."""

from dataclasses import dataclass
from itertools import combinations, pairwise

import numpy as np
from fretboard import hand, tuning_options
from playing_position import placements
from tonal_context import harmonize


@dataclass
class Attack:
    time: float
    score: np.ndarray
    onset: np.ndarray
    post: np.ndarray
    notes: list
    fifth_root: int | None = None
    pair: bool = False


def grip_cost(tones, row):
    """Prefer a compact, ordered voicing when the same notes have several grips."""
    strings = [s for _, (s, _) in sorted(zip(tones, row, strict=True))]
    crossings = sum(a < b for a, b in pairwise(strings))
    skipped = max(strings) - min(strings) + 1 - len(strings)
    high = max(f for _, f in row)
    # Above the octave, moving to a thinner string usually avoids a long reach.
    return crossings * 0.95 + skipped * 0.18 + 0.025 * max(0, high - 12) ** 2


def options(group, tuning, capo, *, compact=False):
    pitches = tuple(n[2] for n in group.notes)
    for size in range(len(pitches), 0, -1):
        choices = []
        for ids in combinations(range(len(pitches)), size):
            tones = tuple(pitches[i] for i in ids)
            for row in placements(tones, tuning, capo):
                frets = [f for _, f in row if f]
                low = min(frets, default=0)
                span = max(frets, default=0) - low
                strength = sum(group.score[p - 21] for p in tones)
                cost = 0.025 * low + 0.06 * span**2 - 3 * strength
                if compact:
                    cost += grip_cost(tones, row)
                choices.append(
                    (
                        cost,
                        low,
                        tuple(
                            (i, 6 - s, f) for i, (s, f) in zip(ids, row, strict=True)
                        ),
                    )
                )
        if choices:
            return sorted(choices)[:24]
    return []


def overlap_cost(current, previous, choices, prior):
    """Protect each still ringing pitch, including transitions into a chord."""
    active = {n[2] for n in current.notes}
    ringing = {
        k: min(1.6, 4 * (n[1] - current.time))
        for k, n in enumerate(previous.notes)
        if n[1] > current.time + 0.06 and n[2] not in active
    }
    if not ringing:
        return 0.0
    penalty = np.zeros((len(choices), len(prior)))
    for j, (_, _, old) in enumerate(prior):
        held = sorted((r for r in old if r[0] in ringing), key=lambda r: -ringing[r[0]])
        if not held:
            continue
        for i, (_, _, new) in enumerate(choices):
            shape = list(new)
            for r in held:
                if playable([*shape, r]):
                    shape.append(r)
                else:
                    penalty[i, j] += ringing[r[0]]
    return penalty


def plan(groups, setup_override=None, *, preserve_ringing=False):
    events = [{"midi": n[2], "strength": n[3]} for g in groups for n in g.notes]
    setups = tuning_options(events) if setup_override is None else [setup_override]

    # Repeated octaves are easiest to move as one shape, with a single
    # intervening string muted by the index finger. Leave isolated dyads alone.
    octave_runs = set()
    if preserve_ringing:
        for left, right in pairwise(groups):
            if right.time - left.time > 0.5:
                continue
            if all(
                len(g.notes) == 2 and abs(g.notes[0][2] - g.notes[1][2]) == 12
                for g in (left, right)
            ):
                octave_runs.update((left.time, right.time))

    # A single setup must cover the whole piece. Prefer tunings that allow
    # complete grips, not just each pitch in isolation.
    def evaluate(setup):
        tuning, capo = tuple(setup["tuning"]), setup["capo"]
        rows = [options(g, tuning, capo, compact=preserve_ringing) for g in groups]
        for g, choices in zip(groups, rows, strict=True):
            if g.time not in octave_runs:
                continue
            for i, (cost, low, shape) in enumerate(choices):
                if len(shape) != 2:
                    continue
                (_, a, f), (_, b, h) = shape
                penalty = 1.5 * abs(abs(a - b) - 2) + 0.8 * (not f or not h)
                choices[i] = (cost + penalty, low, shape)
        missing = sum(
            len(g.notes) - (len(r[0][2]) if r else 0)
            for g, r in zip(groups, rows, strict=True)
        )
        return setup["cost"] + 3 * missing / max(1, len(events)), rows

    _, setup, rows = min(
        ((cost, s, rows) for s in setups for cost, rows in [evaluate(s)]),
        key=lambda x: x[0],
    )
    # Dynamic programming across attacks. Penalize fast shifts and changes
    # of string for repeated notes. Open strings do not fix hand position.
    prev = [(0, 0, ())]
    scores = np.zeros(1)
    back = []
    last = None
    anchors = np.zeros(1)
    fretted_at = np.zeros(1)
    recent = {}
    for g, choices in zip(groups, rows, strict=True):
        if not choices:
            choices.append((0, 0, ()))
        dt = g.time - last.time if last else 1
        old = anchors if preserve_ringing else np.array([r[1] for r in prev])
        new = np.array([r[1] for r in choices])[:, None]
        distance = np.where((old > 0) & (new > 0), abs(new - old), 0)
        elapsed = g.time - fretted_at if preserve_ringing else dt
        cost = (
            scores + 0.12 * distance + np.maximum(0, distance - 1 - 14 * elapsed) ** 2
        )
        if preserve_ringing and last:
            cost += overlap_cost(g, last, choices, prev)
            if g.time in octave_runs and last.time in octave_runs and dt <= 0.5:
                # Sliding the same pair along the neck leaves the picking
                # hand in place. Switching strings between identical rapid
                # strokes also forces a new left-hand grip.
                jump = abs(min(n[2] for n in g.notes) - min(n[2] for n in last.notes))
                if jump <= 5:
                    strings = [
                        tuple(sorted(s for _, s, _ in shape))
                        for _, _, shape in (*prev, *choices)
                    ]
                    changed = np.array(
                        [
                            [a != b for a in strings[: len(prev)]]
                            for b in strings[len(prev) :]
                        ]
                    )
                    cost += (1.5 if not jump else 0.65) * changed
        if preserve_ringing:
            # Follow each path back to the previous occurrence of this grip,
            # even if a bass note or a short fill intervened.
            pitches = tuple(n[2] for n in g.notes)
            at = recent.get(pitches)
            if at is not None and g.time - groups[at].time < 3 and len(back) - at > 1:
                ancestor = np.arange(len(prev))
                for parent in reversed(back[at + 1 :]):
                    ancestor = parent[ancestor]
                same = {r[2]: j for j, r in enumerate(rows[at])}
                index = np.array([same.get(r[2], -1) for r in choices])
                cost += 0.45 * (index[:, None] != ancestor)
            recent[pitches] = len(back)
        if last and dt < 0.65:
            prior = {n[2]: i for i, n in enumerate(last.notes)}
            for i, n in enumerate(g.notes):
                if n[2] not in prior:
                    continue
                j = prior[n[2]]
                a = np.array(
                    [next((s for k, s, _ in row if k == j), -1) for _, _, row in prev]
                )
                b = np.array(
                    [
                        next((s for k, s, _ in row if k == i), -1)
                        for _, _, row in choices
                    ]
                )[:, None]
                cost += 0.55 * ((a >= 0) & (b >= 0) & (a != b))
        back.append(cost.argmin(1))
        scores = cost.min(1) + [r[0] for r in choices]
        if preserve_ringing:
            # An open note leaves the hand free to travel, but cannot teleport it.
            fretted = new[:, 0] > 0
            anchors = np.where(fretted, new[:, 0], anchors[back[-1]])
            fretted_at = np.where(fretted, g.time, fretted_at[back[-1]])
        prev, last = choices, g
    pos = scores.argmin()
    path = []
    for parent, choices in zip(reversed(back), reversed(rows), strict=True):
        path.append(choices[pos][2])
        pos = parent[pos]
    return setup, path[::-1]


def playable(rows):
    shape = [-1] * 6
    for _, s, f in rows:
        if shape[s] != -1:
            return False
        shape[s] = f
    return hand(tuple(shape)) is not None


def sustain(groups, path, attacks=None):
    out = []
    held = []
    cuts = 0
    for g, row in zip(groups, path, strict=True):
        if not row:
            continue
        start = min(g.notes[i][0] for i, _, _ in row)
        shape = list(row)
        active = []
        for idx, s, f in sorted(held, key=lambda h: -out[h[0]][3]):
            old = out[idx]
            if old[1] <= start:
                continue
            if playable([*shape, (idx, s, f)]) and all(
                g.notes[i][2] != old[2] for i, _, _ in row
            ):
                shape.append((idx, s, f))
                active.append((idx, s, f))
            else:
                old[1] = start
                cuts += 1
        for i, s, f in row:
            active.append((len(out), s, f))
            out.append([*g.notes[i], s, f])
            if attacks is not None:
                attacks[id(out[-1])] = g.time
        held = active
    return [n for n in out if n[1] > n[0]], cuts


def restore_sustains(groups, played, setup):
    """Try another string for a cut note across its entire sounding interval."""
    intended = {(t, p): end for group in groups for t, end, p, _ in group.notes}
    starts = np.array([note[0] for note in played])
    if not len(starts) or np.any(np.diff(starts) < 0):
        return
    longest = max(end - t for (t, _), end in intended.items())
    for note in played:
        t, stop, pitch, _, _, old = note
        end = intended[t, pitch]
        if end - stop < 0.06:
            continue
        nearby = played[starts.searchsorted(t - longest) : starts.searchsorted(end)]
        others = [n for n in nearby if n is not note and n[1] > t]
        if any(n[2] == pitch for n in others):
            continue
        # At each new attack, earlier strings must still be physically held.
        shapes = [
            [(p, s, f) for a, b, p, _, s, f in others if a <= at < b]
            for at in {t, *(n[0] for n in others if n[0] > t)}
        ]
        options = []
        for s, root in enumerate(setup["tuning"]):
            fret = pitch - root - setup["capo"]
            if not 0 <= fret <= 24 - setup["capo"]:
                continue
            if fret and abs(fret - old) > 5:
                continue
            if all(playable([*shape, (pitch, s, fret)]) for shape in shapes):
                options.append((abs(fret - old) if fret else 0, s, fret))
        if options:
            _, note[4], note[5] = min(options)
            note[1] = end


def steady_positions(notes, setup):
    """Avoid a brief excursion up or down the neck inside a stable position."""
    from itertools import groupby

    if len(notes) < 3:
        return
    tuning, capo = tuple(setup["tuning"]), setup["capo"]
    rows = [list(g) for _, g in groupby(notes, key=lambda n: n[0])]

    def anchor(row):
        return min((n[5] for n in row if n[5]), default=0)

    fretted = [i for i, row in enumerate(rows) if anchor(row)]
    starts = np.array([n[0] for n in notes])
    longest = max(n[1] - n[0] for n in notes)
    for a, b, c in zip(fretted, fretted[1:], fretted[2:]):
        left, right = anchor(rows[a]), anchor(rows[c])
        row = rows[b]
        t, old = row[0][0], anchor(row)
        if (
            not left
            or not right
            or rows[c][0][0] - rows[a][0][0] > 0.65
            or abs(left - right) > 1
            or min(abs(old - left), abs(old - right)) < 4
        ):
            continue
        end = max(n[1] for n in row)
        surrounding = [
            n
            for n in notes[starts.searchsorted(t - longest) : starts.searchsorted(end)]
            if n[0] != t and n[1] > t
        ]
        times = {t, *(n[0] for n in surrounding if n[0] > t)}
        pitches = tuple(n[2] for n in row)
        original = tuple((6 - n[4], n[5]) for n in row)

        def changes(shape, b=b, pitches=pitches):
            return sum(
                6 - n[4] != s
                for i in (b - 1, b + 1)
                for n in rows[i]
                for p, (s, _) in zip(pitches, shape, strict=True)
                if p == n[2]
            )

        options = []
        for shape in placements(pitches, tuning, capo):
            pos = min((f for _, f in shape if f), default=0)
            distance = max(abs(pos - left), abs(pos - right)) if pos else 0
            if distance > 2 or changes(shape) > changes(original):
                continue
            if grip_cost(pitches, shape) > grip_cost(pitches, original):
                continue
            if all(
                playable(
                    [(p, s, f) for u, e, p, _, s, f in surrounding if u <= at < e]
                    + [
                        (n[2], 6 - s, f)
                        for n, (s, f) in zip(row, shape, strict=True)
                        if n[1] > at
                    ]
                )
                for at in times
            ):
                options.append(
                    (changes(shape), distance, grip_cost(pitches, shape), shape)
                )
        if options:
            for n, (s, f) in zip(row, min(options)[-1], strict=True):
                n[4], n[5] = 6 - s, f


def stable_octaves(notes, setup):
    """Keep the previous octave shape through a short overlapping fill."""
    from itertools import groupby

    rows = [
        sorted(g, key=lambda n: n[2]) for _, g in groupby(notes, key=lambda n: n[0])
    ]
    for previous, current, following in zip(rows, rows[1:], rows[2:]):
        if len(previous) != 2 or len(current) != 2 or len(following) != 1:
            continue
        a, b = previous
        low, high = current
        fill = following[0]
        if (
            b[2] - a[2] != 12
            or b[4] - a[4] != 2
            or (a[2], b[2]) != (low[2], high[2])
            or low[4:] != a[4:]
            or high[4] == b[4]
            or fill[4] != b[4]
            or not low[1] <= fill[0] < high[1]
            or fill[0] - a[0] > 0.6
        ):
            continue
        # The lower string is free. Use it for the nearby melody note
        # instead of changing the octave grip early to make room for it.
        fret = fill[2] - setup["tuning"][a[4]] - setup["capo"]
        if not 0 <= fret <= 24 - setup["capo"] or abs(fret - a[5]) > 2:
            continue
        pos, other = high[4:], fill[4:]
        high[4:] = b[4:]
        fill[4:] = [a[4], fret]
        try:
            verify(notes, setup)
        except ValueError:
            high[4:], fill[4:] = pos, other


def verify(notes, setup):
    active = []
    for start, end, pitch, _, string, fret in sorted(notes):
        active = [a for a in active if a[0] > start]
        active.append((end, string, fret))
        if (
            pitch != setup["tuning"][string] + setup["capo"] + fret
            or not 0 <= fret <= 24 - setup["capo"]
            or not playable(active)
        ):
            raise ValueError("Invalid overlapping fingering")


def arrange(parts, ctx, *, written=None, routes=None):
    plans = [plan(groups) for groups in parts]
    # Only try a displaced pitch on a simultaneous, independently detected
    # attack. Never create an attack in the other part or move its existing grip.
    dropped = []
    for owner, (groups, (_, path)) in enumerate(zip(parts, plans, strict=True)):
        for g, row in zip(groups, path, strict=True):
            for i, n in enumerate(g.notes):
                if not any(j == i for j, _, _ in row):
                    dropped.append((owner, g.time, n))
    moved = 0
    for owner, time, n in dropped:
        if routes and time in routes[owner]:
            continue
        key = n[2] - 21
        candidates = []
        for dest, groups in enumerate(parts):
            if dest == owner or not groups:
                continue
            index = min(range(len(groups)), key=lambda j: abs(groups[j].time - time))
            g = groups[index]
            if routes and g.time in routes[dest]:
                continue
            setup, path = plans[dest]
            row = path[index]
            if (
                abs(g.time - time) > 0.04
                or not row
                or g.onset[key] < 0.18
                or g.post[key] < 0.22
            ):
                continue
            keys = [g.notes[j][2] - 21 for j, _, _ in row]
            if (
                key in keys
                or len(harmonize(keys + [key], g.score, g.time, ctx)) != len(keys) + 1
            ):
                continue
            for s, p in enumerate(setup["tuning"]):
                f = n[2] - p - setup["capo"]
                if not 0 <= f <= 24 - setup["capo"] or not playable(
                    [*row, (len(g.notes), s, f)]
                ):
                    continue
                anchors = [v for _, _, v in row if v]
                if f and (not anchors or abs(f - min(anchors)) > 2):
                    continue
                candidates.append((g.score[key], dest, index, s, f))
        if candidates:
            _, dest, index, s, f = max(candidates)
            g = parts[dest][index]
            path = plans[dest][1]
            path[index] = (*path[index], (len(g.notes), s, f))
            g.notes.append(n)
            moved += 1
    print("unplaced", len(dropped), "reassigned", moved, flush=True)
    for groups, (setup, path) in zip(parts, plans, strict=True):
        attacks = {} if written is not None else None
        notes, cuts = sustain(groups, path, attacks)
        verify(notes, setup)
        if written is not None:
            written.append((setup, [(attacks[id(n)], *n[1:]) for n in notes]))
        print(
            "tuning",
            setup["tuning"],
            "capo",
            setup["capo"],
            "releases",
            cuts,
            flush=True,
        )
        yield notes
