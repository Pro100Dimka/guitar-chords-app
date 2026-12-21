"""Keep a foreground voice playable while returning chord tones to the backing."""

import itertools

import numpy as np
from playing_position import placements


def rhythm_path(parts, ticks, wave, protected=()):
    """Decode both hands jointly using beat patterns observed in this take."""
    from collections import Counter, defaultdict

    from lead_mask import role_ratios

    if len(parts) != 2 or not all(parts) or len(ticks) < 3:
        return parts
    events = sorted((n[0], r, n) for r, hand in enumerate(parts) for n in hand)
    groups = [list(g) for _, g in itertools.groupby(events, key=lambda e: e[0])]
    times = np.array([g[0][0] for g in groups])
    pulse = np.median(np.diff(ticks))
    if pulse <= 0:
        return parts
    # Twelve bins distinguish straight and triplet subdivisions. Quantization
    # is only for comparison. Playback retains the actual time and duration.
    clock = np.interp(times, ticks, np.arange(len(ticks)))
    clock += (np.minimum(times - ticks[0], 0) + np.maximum(times - ticks[-1], 0)) / pulse
    slots = np.rint(clock * 12).astype(int)
    beats = defaultdict(list)
    pitches = []
    original = []
    guard = {(n[0], n[2]) for n in protected}
    for i, group in enumerate(groups):
        beats[slots[i] // 12].append(i)
        pitches.append(frozenset(n[2] for _, _, n in group))
        original.append(frozenset(n[2] for _, r, n in group if r))

    # Each entry describes how often this subdivision carries a chord,
    # melody or both for a given pattern of attacks across the beat.
    dictionary = defaultdict(Counter)
    patterns = {}
    occurrences = defaultdict(list)
    for indices in beats.values():
        pattern = tuple(sorted({slots[i] % 12 for i in indices}))
        for i in indices:
            key = pattern, slots[i] % 12, min(3, len(pitches[i]))
            patterns[i] = key
            dictionary[key][bool(original[i])] += 1
            for p in pitches[i]:
                occurrences[p].append(i)
    # Compare pitch and rhythm on both sides, allowing different endings.
    fingerprints = [
        {(slots[j] - slot, q) for j in range(
            slots.searchsorted(slot - 12), slots.searchsorted(slot + 13)
        ) for q in pitches[j]} for slot in slots
    ]
    tuning = (min(40, min(n[2] for _, _, n in events)), 45, 50, 55, 59, 64)

    def transition(last, lead, i):
        if times[i] - times[i - 1] > pulse:
            return 0.
        if bool(last) != bool(lead):
            return -.35
        if last and lead:
            return -.08 * min(8, abs(max(last) - max(lead)))
        return 0.

    scores = {}
    links = []
    for i, group in enumerate(groups):
        keys, seed = pitches[i], original[i]
        t = times[i]
        choices = {seed: 0.}
        if len(keys) == len(group) and len(seed) <= 1 and not any(
                (t, p) in guard for p in keys):
            votes = {}
            for p in sorted(keys):
                here = fingerprints[i]
                if len(here) < 4 or (seed and p not in seed):
                    continue
                agreement = 0
                for j in occurrences[p]:
                    if abs(slots[j] - slots[i]) <= 24:
                        continue
                    other = fingerprints[j]
                    if len(here & other) >= .65 * len(here | other):
                        agreement += 1 if (p in original[j]) != (p in seed) else -1
                if agreement > 0:
                    votes[p] = agreement
            if votes:
                k = round(t * 16000)
                clip = wave[k:k + 1920]
                if len(clip) < 960 or not np.any(clip):
                    votes.clear()
                else:
                    ratios = dict(zip(keys, role_ratios(clip, list(keys)), strict=True))
            for p, agreement in votes.items():
                alternative = seed ^ {p}
                base = tuple(sorted(keys - alternative))
                if base and not placements(base, tuning, 0):
                    continue
                if alternative:
                    end = next(n[1] for _, _, n in group if n[2] == p)
                    if any(n[0] < end - .05 and n[1] > t + .05 for n in parts[1]):
                        continue
                # Leave this event out of the rhythm prior. Require local
                # acoustic support even for a unanimous recurring phrase.
                sign = 1 if alternative else -1
                support = sign * (2 * ratios[p] - 1)
                if support < -.5:
                    continue
                counts = dictionary[patterns[i]]
                prior = np.log((counts[bool(alternative)] + 1) / counts[bool(seed)])
                choices[alternative] = (.6 * np.log1p(agreement) + support
                                        + .35 * np.clip(prior, -2, 2) - .85)
        # Viterbi over the original and playable alternative assignments.
        # Reset at rests. An isolated hand change costs more than continuation.
        prev = scores
        scores = {}
        pointers = {}
        for lead, local in choices.items():
            best = max(prev, key=lambda last: prev[last] + transition(last, lead, i), default=None)
            pointers[lead] = best
            scores[lead] = local + (0 if best is None else prev[best] + transition(best, lead, i))
        links.append(pointers)
    result = [[], []]
    state = max(scores, key=scores.get)
    for i in reversed(range(len(groups))):
        for _, role, n in groups[i]:
            result[role if state == original[i] else int(n[2] in state)].append(n)
        state = links[i][state]
    return [sorted(hand) for hand in result]


def phrase_roles(parts, wave, pulse, protected=()):
    """Keep interleaved picking together and reconnect a melody across chord attacks."""
    from bisect import bisect_left, bisect_right

    from lead_mask import role_ratios

    if not parts[0] or pulse <= 0:
        return parts
    guard = {(t, p) for t, _, p, _ in protected}
    events = sorted((n[0], role, n) for role, part in enumerate(parts) for n in part)
    rows = []
    for t, group in itertools.groupby(events, key=lambda item: item[0]):
        hands = [[], []]
        for _, role, n in group:
            hands[role].append(n)
        rows.append(hands)
    times = sorted({t for t, _, _ in events})
    tuning = (min(40, min(n[2] for _, _, n in events)), 45, 50, 55, 59, 64)
    ratios = {}

    def evidence(i):
        if i not in ratios:
            k = round(times[i] * 16000)
            keys = [n[2] for notes in rows[i] for n in notes]
            clip = wave[k:k + 1920]
            ratios[i] = (
                dict(zip(keys, role_ratios(clip, keys), strict=True))
                if len(clip) >= 960 and np.any(clip)
                else dict.fromkeys(keys, 0.5)
            )
        return ratios[i]

    def around(t, width):
        return range(bisect_left(times, t - width), bisect_right(times, t + width))

    def playable(notes):
        keys = tuple(sorted(n[2] for n in notes))
        return len(set(keys)) == len(keys) and bool(placements(keys, tuning, 0))

    # Unlike a monophonic line, a picked chord has ringing strings and
    # wide intervals. Require a playable grip and a common acoustic source.
    joined = set()
    for i, (low, high) in enumerate(rows):
        if low or len(high) != 1 or i in joined:
            continue
        near = around(times[i], 2 * pulse)
        if len(near) < 5 or sum(bool(rows[j][0]) for j in near) < 2:
            continue
        if any(len(rows[j][0]) + len(rows[j][1]) > 2 for j in near):
            continue
        if sum(bool(rows[j][0] and rows[j][1]) for j in near) > 1:
            continue
        if any((times[j], n[2]) in guard for j in near for n in rows[j][1]):
            continue
        if max(np.diff([times[j] for j in near])) > pulse:
            continue
        votes = [v for j in near for v in evidence(j).values()]
        if np.median(votes) > .25 or max(votes) > .6:
            continue
        # Check the sounding notes, including strings picked before this window.
        for j in near:
            held = [n for h in around(times[j], 3 * pulse) if h <= j
                    for hand in rows[h] for n in hand if n[1] > times[j] + .03]
            if not playable(held):
                break
        else:
            joined.update(near)

    # Consider only original lead anchors. An inferred transfer must never
    # provide support for another transfer farther along the phrase.
    anchors = [i for i, (_, high) in enumerate(rows) if high and i not in joined]
    moved = {}
    returned = set()
    shapes = [frozenset(n[2] for hand in row for n in hand) for row in rows]
    for i in anchors:
        low, high = rows[i]
        if not low or len(high) != 1:
            continue
        t, end, p, _ = high[0]
        if (t, p) in guard or not playable(low + high):
            continue
        # A top string that returns with the same grip, shares the decay
        # of its neighbours and has no distinct lead energy belongs to it.
        peers = [j for j in around(t, 6 * pulse)
                 if j != i and shapes[i] <= shapes[j] and not rows[j][1]]
        if not peers:
            continue
        if not any(abs(n[1] - end) < .06 for n in low):
            continue
        if any(not rows[j][0] and any(abs(n[2] - p) <= 4 for n in rows[j][1])
               for j in around(t, pulse)):
            continue
        if evidence(i)[p] < .5 and abs(evidence(i)[p] - np.median(
                [evidence(i)[n[2]] for n in low])) < .25:
            returned.add(i)
    joined.update(returned)
    anchors = [i for i in anchors if i not in returned]
    # Two guitars may attack on exactly the same beat. A moving voice
    # above a recurring grip is also an anchor if it has its own decay
    # and a distinct harmonic balance in the separated audio.
    independent = []
    for i in anchors:
        t = times[i]
        low, high = rows[i]
        if not any(rows[j][0] for j in around(t, .065)):
            independent.append(t)
            continue
        if len(low) < 2 or len(high) != 1:
            continue
        _, end, p, _ = high[0]
        base = {n[2] for n in low}
        if not any(len(base & shapes[j]) >= 2 and p not in shapes[j]
                   for j in around(t, 3 * pulse)):
            continue
        if (evidence(i)[p] > max(evidence(i)[q] for q in base) + .2
                and all(abs(n[1] - end) > .08 for n in low)):
            independent.append(t)

    def separate_voice(t):
        return bisect_right(independent, t + 4 * pulse) - bisect_left(
            independent, t - 4 * pulse
        ) >= 2

    for left, right in itertools.pairwise(anchors):
        span = times[right] - times[left]
        if right == left + 1 or span > 3 * pulse or span < .14:
            continue
        a, b = (max(n[2] for n in rows[j][1]) for j in (left, right))
        for i in range(left + 1, right):
            if i in joined:
                continue
            chord = rows[i][0]
            top = max(chord, key=lambda n: n[2])
            t, _, p, _ = top
            if min(t - times[left], times[right] - t) < .065:
                continue
            if max(abs(p - a), abs(p - b)) > 5:
                continue
            near = around(t, 3 * pulse)
            grips = [{n[2] for n in rows[j][0]} for j in near
                     if j != i and len(rows[j][0]) >= 2]
            if len(grips) < 2:
                continue
            rest = [n for n in chord if n is not top]
            base = {n[2] for n in rest}
            repeated = sum(p in g and len(base & g) >= 1 for g in grips)
            tone = evidence(i)[p]
            contrast = tone - max((evidence(i)[q] for q in base), default=.5)
            if not separate_voice(t):
                continue
            if repeated and contrast < .4:
                continue
            if rest:
                stable = sum(len(base & g) >= 2 for g in grips)
                if not (contrast > .3 or (stable >= 2 and p - max(base) >= 5)):
                    continue
                if not playable(rest):
                    continue
            else:
                if tone < .65 and any(p in g for g in grips):
                    continue
                if not any(rows[j][0] for j in (left, right)) and not any(
                    len(g) >= 3 for g in grips
                ):
                    continue
            if any(n[1] > t + .06 for n in rows[left][1]):
                continue
            moved[i] = top
    # The solo may cross below a ringing top string. Identify the changed
    # member of an otherwise recurring grip instead of always taking its top.
    for i, (low, high) in enumerate(rows):
        if i in moved or i in joined or high or len(low) < 3:
            continue
        t = times[i]
        if not separate_voice(t):
            continue
        near = around(t, 4 * pulse)
        if any(j != i and shapes[i] <= shapes[j] for j in near):
            continue
        k = bisect_left(anchors, i)
        if not k or k == len(anchors):
            continue
        left, right = anchors[k - 1], anchors[k]
        if t - times[left] > 2 * pulse or times[right] - t > 2 * pulse:
            continue
        if min(t - times[left], times[right] - t) < .07:
            continue
        if any(n[1] > t + .06 for n in rows[left][1]):
            continue
        matches = []
        for n in low:
            p = n[2]
            if any(min(abs(q[2] - p) for q in rows[j][1]) > 5 for j in (left, right)):
                continue
            base = shapes[i] - {p}
            if sum(base <= shapes[j] and p not in shapes[j] for j in near) < 2:
                continue
            if any(p in shapes[j] and len(base & shapes[j]) >= 2 for j in near if j != i):
                continue
            if playable([q for q in low if q is not n]):
                matches.append(n)
        if len(matches) == 1:
            moved[i] = matches[0]
    # Off-beat single notes can form an independent phrase even when the
    # original hand path put the entire run into the accompaniment.
    for i, (low, high) in enumerate(rows):
        if high or len(low) != 1 or i in joined or i in moved:
            continue
        t, end, p, _ = low[0]
        near = around(t, 3 * pulse)
        chords = [j for j in near if len(rows[j][0]) >= 3]
        if len(chords) < 3 or not chords[0] < i < chords[-1]:
            continue
        if any(p in shapes[j] for j in chords):
            continue
        if any(abs(times[j] - t) < .07 for j in near if j != i):
            continue
        singles = [j for j in near if len(shapes[j]) == 1
                   and abs(times[j] - t) <= 1.5 * pulse
                   and abs(next(iter(shapes[j])) - p) <= 5]
        if len(singles) < 3 or len({shapes[j] for j in singles}) < 2:
            continue
        if not separate_voice(t) or evidence(i)[p] < .35:
            continue
        if any(n[1] > t + .04 and n[0] < end - .04 for j in near for n in rows[j][1]):
            continue
        if p >= min(min(shapes[j]) for j in chords) + 5:
            moved[i] = low[0]
    # Follow a moving line across simultaneous attacks even when no
    # solo-only attack has been assigned yet. Keep the recurring grip.
    line = {}
    for i, (low, high) in enumerate(rows):
        if i in joined or high or len(low) < 3:
            continue
        votes = evidence(i)
        note = max(low, key=lambda n: votes[n[2]])
        p = note[2]
        base = shapes[i] - {p}
        if (len(base) >= 2 and p > min(base) and votes[p] > .5
                and votes[p] > max(votes[q] for q in base) + .2
                and playable([n for n in low if n is not note])):
            line[i] = note
    for i, note in line.items():
        t, end, p, _ = note
        base = shapes[i] - {p}
        peers = [j for j in around(t, 2 * pulse) if j in line and j != i
                 and base <= shapes[j] - {line[j][2]} and abs(line[j][2] - p) <= 5]
        if len(peers) < 2 or all(line[j][2] == p for j in peers):
            continue
        if not any(n[1] > t + .04 and n[0] < end - .04
                   for j in around(t, 4 * pulse) for n in rows[j][1]):
            moved[i] = note

    # A short melodic phrase can also cross several chord changes.
    # Use both sides of the phrase as evidence, without propagating
    # provisional transfers into the next window.
    for i, (low, high) in enumerate(rows):
        if high or i in joined or i in moved:
            continue
        t = times[i]
        near = around(t, 4 * pulse)
        leads = [j for j in near if len(rows[j][1]) == 1 and j not in joined]
        backing = [j for j in near if len(rows[j][0]) >= 2]
        if len(leads) < 3 or len(backing) < 2:
            continue
        if not any(times[j] < t for j in leads) or not any(times[j] > t for j in leads):
            continue
        votes = evidence(i)
        note = max(low, key=lambda n: votes[n[2]])
        _, end, p, _ = note
        base = shapes[i] - {p}
        if votes[p] < .5 or (base and (p <= min(base) or
                votes[p] < max(votes[q] for q in base) + .2)):
            continue
        if not base and not any(n[0] < t - .065 and n[1] > t + .04
                                for j in backing for n in rows[j][0]):
            continue
        if base and not playable([q for q in low if q is not note]):
            continue
        if any(abs(times[j] - t) < .065 or (times[j] < end - .05
               and rows[j][1][0][1] > t + .05) for j in leads):
            continue
        if sum(p in shapes[j] and bool(base & shapes[j]) for j in backing if j != i) >= 2:
            continue
        close = [j for j in leads if abs(times[j] - t) <= 2 * pulse
                 and abs(rows[j][1][0][2] - p) <= 5]
        if len(close) >= 2 and any(rows[j][1][0][2] != p for j in close):
            moved[i] = note
    if not joined and not moved:
        return parts
    out = [[], []]
    for i, (low, high) in enumerate(rows):
        if i in joined:
            out[0].extend(low + high)
        elif i in moved:
            out[0].extend(n for n in low if n is not moved[i])
            out[1].append(moved[i])
        else:
            out[0].extend(low)
            out[1].extend(high)
    return [sorted(hand) for hand in out]


def parallel_octaves(parts, pulse, protected=()):
    """Follow a moving octave pair over a separately repeated bass string."""
    if not all(parts) or pulse <= 0:
        return parts
    backing, lead = parts
    chords = {
        t: list(g) for t, g in itertools.groupby(sorted(backing), key=lambda n: n[0])
    }
    times = np.array(list(chords))
    lines = [
        (t, list(g)) for t, g in itertools.groupby(sorted(lead), key=lambda n: n[0])
    ]
    guarded = {(t, p) for t, _, p, _ in protected}
    candidates = []
    for i, (t, notes) in enumerate(lines):
        if len(notes) != 1:
            continue
        j = times.searchsorted(t)
        at = min(times[max(0, j - 1) : j + 1], key=lambda u: abs(u - t))
        if abs(at - t) > min(0.035, pulse / 10):
            continue
        p = notes[0][2] - 12
        keys = {n[2] for n in chords[at]}
        if p not in keys or min(keys) >= p or (at, p) in guarded:
            continue
        lower = next(n for n in chords[at] if n[2] == p)
        # A held pedal under short melody notes belongs to the backing.
        if lower[1] - notes[0][1] > 0.06 or lower[1] - t < 0.055:
            continue
        candidates.append((i, t, lower, keys - {p}))
    moved = set()
    additions = []
    for j, (i, t, lower, backing_keys) in enumerate(candidates):
        p = lower[2]
        nearby = [
            (u, note[2], keys)
            for index, u, note, keys in candidates[max(0, j - 6) : j + 7]
            if abs(index - i) <= 5 and abs(u - t) <= 2 * pulse and abs(note[2] - p) <= 5
        ]
        # Require multiple attacks on two distinct octaves, with the same
        # bass continuing through the change. Never infer a missing pitch.
        supported = False
        for bass in backing_keys:
            phrase = [q for _, q, keys in nearby if bass < q and bass in keys]
            if (
                len(phrase) >= 4
                and phrase.count(p) >= 2
                and any(q != p and phrase.count(q) >= 2 for q in phrase)
            ):
                supported = True
                break
        if not supported or tuple(lower) in moved:
            continue
        end = min(lower[1], lines[i][1][0][1])
        if i + 1 < len(lines):
            end = min(end, lines[i + 1][0])
        if end - t < 0.055 or any(u < t < e for u, e, *_ in lead):
            continue
        tuning = (40, 45, 50, 55, 59, 64)
        if not any(
            abs(a - b) == 2 and abs(f - g) <= 3
            for (a, f), (b, g) in placements((p, p + 12), tuning, 0)
        ):
            continue
        moved.add(tuple(lower))
        additions.append((t, end, p, lower[3]))
    if not additions:
        return parts
    return [n for n in backing if tuple(n) not in moved], sorted([*lead, *additions])


def octave_reach(parts, pulse, protected=()):
    """Split octave doublings that force the backing hand out of position."""
    from bisect import bisect_left

    from fretboard import STANDARD

    if not all(parts) or pulse <= 0:
        return parts
    backing, lead = parts
    guard = {(t, p) for t, _, p, _ in protected}
    rows = {
        t: list(g) for t, g in itertools.groupby(sorted(backing), key=lambda n: n[0])
    }
    lines = {t: list(g) for t, g in itertools.groupby(sorted(lead), key=lambda n: n[0])}
    times, attacks = list(rows), list(lines)
    tuning = (min(40, min(n[2] for n in backing)), *STANDARD[1:])

    def positions(row):
        return {
            min((f for _, f in grip if f), default=0)
            for grip in placements(tuple(sorted(n[2] for n in row)), tuning, 0)
        }

    def near(t):
        j = bisect_left(attacks, t)
        return min(attacks[max(0, j - 1) : j + 1], key=lambda u: abs(t - u))

    moved = {}
    for i, t in enumerate(times):
        row = rows[t]
        if len(row) < 3 or t in moved:
            continue
        high = min(positions(row), default=0)
        if high < 7:
            continue

        # Require a genuinely low position nearby, not just an alternate
        # way of playing an adjacent chord higher up the neck.
        def low_neighbor(i, t, high=high):
            return any(
                abs(u - t) <= min(0.35, pulse * 0.65)
                and max(positions(rows[u]), default=high) <= high - 6
                for u in times[max(0, i - 3) : i + 4]
                if u != t and len(rows[u]) >= 2
            )

        at = near(t)
        keys = {n[2] for n in row}
        if abs(at - t) > 0.035:
            # An isolated high doubling can begin the next melodic phrase.
            # Keep the lower octave and all other chord tones together.
            p = max(keys)
            if (
                len(row) < 4
                or p - 12 not in keys
                or (t, p) in guard
                or not low_neighbor(i, t)
                or not 0 < at - t <= min(0.35, pulse * 0.6)
                or abs(max(n[2] for n in lines[at]) - p) > 4
                or min(positions([n for n in row if n[2] != p]), default=high)
                > high - 5
            ):
                continue
            note = next(n for n in row if n[2] == p)
            # A ringing string need not prevent a melodic pickup. Require
            # one fixed string for it throughout all overlapping lead grips.
            overlap = [n for n in lead if n[0] < note[1] and n[1] > t]
            if note[1] < at or any(n[2] == p for n in overlap):
                continue
            available = {s for (s,) in placements((p,), STANDARD, 0)}
            for start in {t, *(n[0] for n in overlap if n[0] > t)}:
                ringing = tuple(n[2] for n in overlap if n[0] <= start < n[1])
                available.intersection_update(
                    grip[0] for grip in placements((p, *ringing), STANDARD, 0)
                )
            if available:
                moved[t] = (note, t)
            continue
        # A repeated octave with matching attacks and releases belongs
        # together when its lower note forces a large shift on several grips.
        p = max(n[2] for n in lines[at]) - 12
        if p not in keys or p == min(keys):
            continue
        run = []
        forced = 0
        for u in times[i : i + 16]:
            if u - t > 2 * pulse or u in moved or (u, p) in guard:
                break
            v = near(u)
            chord = lines[v]
            other = {n[2] for n in chord}
            lower = next((n for n in rows[u] if n[2] == p), None)
            if (
                not lower
                or lower[1] - v < 0.055
                or len(rows[u]) < 2
                or abs(u - v) > 0.025
                or (run and (v <= run[-1][1] or v - run[-1][1] > pulse * 0.55))
                or max(other) != p + 12
                or min(other) <= p
                or abs(lower[1] - max(n[1] for n in chord if n[2] == p + 12)) > 0.08
                or not placements(tuple(sorted(other | {p})), STANDARD, 0)
            ):
                break
            low = min(positions([n for n in rows[u] if n[2] != p]), default=high)
            if low > high - 5:
                break
            forced += min(positions(rows[u]), default=0) >= high
            run.append((lower, v))
        if forced >= 3 and (
            low_neighbor(i, t) or low_neighbor(i + len(run) - 1, run[-1][0][0])
        ):
            moved.update({n[0]: (n, v) for n, v in run})
    if not moved:
        return parts
    keep = [n for n in backing if n[0] not in moved or n != moved[n[0]][0]]
    added = [(v, n[1], n[2], n[3]) for n, v in moved.values()]
    return keep, sorted([*lead, *added])


def reachable_changes(parts, protected=()):
    """Resolve forced jumps using strings heard in the other player's phrase."""
    from bisect import bisect_left
    from functools import lru_cache

    if not all(parts):
        return parts
    hands = [
        {t: list(g) for t, g in itertools.groupby(sorted(part), key=lambda n: n[0])}
        for part in parts
    ]
    times = [list(h) for h in hands]
    tuning = [(min(40, min(n[2] for n in part)), 45, 50, 55, 59, 64) for part in parts]
    guard = {(t, p) for t, _, p, _ in protected}

    @lru_cache(None)
    def positions(role, keys):
        return {
            min((f for _, f in shape if f), default=0)
            for shape in placements(keys, tuning[role], 0)
        }

    def pitches(row):
        return {n[2] for n in row}

    def anchors(role, row):
        return positions(role, tuple(sorted(pitches(row))))

    def distance(a, b):
        return min((abs(x - y) if x and y else 0 for x in a for y in b), default=99)

    def nearby(role, t):
        ts = times[role]
        i = bisect_left(ts, t)
        return [s for s in ts[max(0, i - 3) : i + 4] if s != t and abs(s - t) <= 0.55]

    def effort(trial, run, moves):
        cost = moves * len(run)
        for j, h in enumerate(hands):
            span = sorted(set(run).union(*(nearby(j, s) for s in run)))
            costs = {}
            previous = None
            for u in span:
                row = trial[j].get(u, h[u])
                keys = tuple(sorted(pitches(row)))
                if len(keys) != len(row) or len(keys) < min(2, len(h[u])):
                    return float("inf")
                options = {}
                for shape in placements(keys, tuning[j], 0):
                    frets = [f for _, f in shape if f]
                    pos = min(frets, default=0)
                    skipped = (
                        max(s for s, _ in shape)
                        - min(s for s, _ in shape)
                        + 1
                        - len(shape)
                    )
                    penalty = skipped if u in run and len(keys) >= 3 else 0
                    options[pos] = min(options.get(pos, float("inf")), penalty)
                if not options:
                    return float("inf")
                if previous is not None:
                    dt = u - previous
                    for pos in options:
                        options[pos] += min(
                            score + travel(pos, old, dt) for old, score in costs.items()
                        )
                costs = options
                previous = u
            cost += min(costs.values())
        return cost

    def travel(x, y, dt):
        shift = abs(x - y) if x and y else 0
        return shift * 0.25 + max(0, shift - 1 - 14 * dt) ** 2

    for role, hand in enumerate(hands):
        other = 1 - role
        for a, b in itertools.pairwise(times[role]):
            if b - a > 0.2:
                continue
            left, right = anchors(role, hand[a]), anchors(role, hand[b])
            jump = distance(left, right)
            if jump < 6 or jump == 99:
                continue
            t = a if min(left) > min(right) else b
            if (
                t not in hands[other]
                or len(hand[t]) < 3
                or len(hand[t]) > 6
                or len(hands[other][t]) > 6
            ):
                continue
            groups = [h[t] for h in hands]
            base, top = map(pitches, groups)
            if base & top:
                continue
            # A crossing can put the lower octave of a sustained melody
            # into the backing and a recurring chord tone into the lead.
            # Require both voices to continue on either side of the swap.
            exchanges = []
            if role == 0 and len(top) >= 2 and max(top) - 12 in base - {min(base)}:
                continuing = []
                for j in range(2):
                    neighbors = nearby(j, t)
                    before = max((u for u in neighbors if u < t), default=None)
                    after = min((u for u in neighbors if u > t), default=None)
                    if before is None or after is None:
                        break
                    continuing.append(
                        pitches(hands[j][before]) & pitches(hands[j][after])
                    )
                octave = max(top) - 12
                if len(continuing) == 2 and max(top) in continuing[1]:
                    for p in sorted((top & continuing[0]) - continuing[1]):
                        if top - {p} <= continuing[1] and not any(
                            u < t < end and key == octave for u, end, key, _ in parts[1]
                        ):
                            exchanges.append(((octave,), (p,)))
            # Otherwise move only tones already played by the destination nearby.
            # Retain the bass and the highest melody on an existing lead.
            choices = []
            for j, g in enumerate(groups):
                context = set().union(
                    *(pitches(hands[1 - j][u]) for u in nearby(1 - j, t))
                )
                movable = sorted(
                    (pitches(g) & context) - {min(base) if j == 0 else max(top)}
                )
                choices.append(
                    [
                        subset
                        for count in range(min(2, len(movable)) + 1)
                        for subset in itertools.combinations(movable, count)
                    ]
                )
            best = None
            for up, down in itertools.chain(itertools.product(*choices), exchanges):
                moved = set(up + down)
                if not moved:
                    continue
                # Keep the same strings together through consecutive strokes.
                run = sorted(
                    [t]
                    + [
                        s
                        for s in nearby(role, t)
                        if s in hands[other]
                        and abs(s - t) <= 0.35
                        and len(hand[s]) >= 3
                        and set(up) <= pitches(hands[0][s])
                        and set(down) <= pitches(hands[1][s])
                        and len(pitches(hand[s]) & pitches(hand[t])) >= len(hand[t]) - 1
                    ]
                )
                if up not in choices[0] and len(run) != 1:
                    continue
                if any(
                    (s, p) in guard or p in pitches(hands[0][s]) & pitches(hands[1][s])
                    for s in run
                    for p in moved
                ):
                    continue
                trial = [{}, {}]
                for s in run:
                    for j, h in enumerate(hands):
                        trial[j][s] = [n for n in h[s] if n[2] not in moved] + [
                            n for n in hands[1 - j][s] if n[2] in moved
                        ]
                if (
                    distance(
                        anchors(role, trial[role].get(a, hand[a])),
                        anchors(role, trial[role].get(b, hand[b])),
                    )
                    >= 6
                ):
                    continue
                cost = effort(trial, run, len(moved))
                if cost < jump and (best is None or cost < best[0]):
                    best = cost, trial
            if best:
                for h, d in zip(hands, best[1], strict=True):
                    h.update(d)
    return [sorted(itertools.chain.from_iterable(h.values())) for h in hands]


def uncross_phrase(parts, wave, foreground=()):
    """Keep a moving upper voice over a bass line when both briefly swap hands."""
    from lead_mask import role_ratios

    low, high = map(list, parts)
    guarded = {(t, p) for t, _, p, _ in foreground}
    lines = [list(g) for _, g in itertools.groupby(sorted(high), key=lambda n: n[0])]
    for i in range(1, len(lines) - 1):
        p = lines[i][0][2]
        if len(lines[i]) != 1 or min(n[2] for n in lines[i - 1]) - p < 12:
            continue
        j = i + 1
        while j < len(lines) and len(lines[j]) == 1 and abs(lines[j][0][2] - p) <= 5:
            j += 1
        if j == len(lines) or min(n[2] for n in lines[j]) - p < 12:
            continue
        start, stop = lines[i - 1][0][0], lines[j][0][0]
        if stop - start > 2.5:
            continue
        bass = [row[0] for row in lines[i:j]]
        if any(
            not np.any(wave[round(n[0] * 16000) : round(n[0] * 16000) + 1600, 0])
            for n in bass
        ):
            continue
        if any(
            n not in high
            or n[2] < 40
            or (n[0], n[2]) in guarded
            or role_ratios(
                wave[round(n[0] * 16000) : round(n[0] * 16000) + 1600], [n[2]]
            )[0]
            > 0.35
            for n in bass
        ):
            continue
        nearby = [
            u for u, _, q, _ in low if abs(q - p) <= 5 and start - 2 <= u <= stop + 2
        ]
        if not nearby or min(nearby) > start or max(nearby) < bass[-1][0]:
            continue
        inside = [n for n in low if start < n[0] < stop]
        if not inside or min(n[2] for n in inside) < p + 10:
            continue
        groups = [
            list(g) for _, g in itertools.groupby(sorted(inside), key=lambda n: n[0])
        ]
        if any(len(g) > 2 for g in groups):
            continue
        top = [max(g, key=lambda n: n[2]) for g in groups]
        chain = [
            max(n[2] for n in lines[i - 1]),
            *(n[2] for n in top),
            max(n[2] for n in lines[j]),
        ]
        if max(abs(a - b) for a, b in itertools.pairwise(chain)) > 5:
            continue
        proposed = [
            sorted([n for n in low if n not in top] + bass),
            sorted([n for n in high if n not in bass] + top),
        ]

        def feasible(part, moved):
            for u, e, _, _ in moved:
                overlap = [n for n in part if n[0] < e - 0.03 and n[1] > u + 0.03]
                for at in {u, *(n[0] for n in overlap if n[0] > u)}:
                    keys = tuple(
                        sorted(n[2] for n in overlap if n[0] <= at < n[1] - 0.03)
                    )
                    if keys and (
                        len(set(keys)) < len(keys)
                        or not placements(keys, (40, 45, 50, 55, 59, 64), 0)
                    ):
                        return False
            return True

        if feasible(proposed[0], bass) and feasible(proposed[1], top):
            low, high = proposed
    return low, high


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
