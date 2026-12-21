"""Verify faint re-attacks within previously heard guitar shapes."""

import itertools

import numpy as np
from playing_position import placements
from scipy.fft import rfft


def adjacent_strings(grip, chord, tuning):
    """Can a pick sweep the requested strings without changing the grip?"""
    pitches = tuple(sorted(chord))
    for shape in placements(pitches, tuning, 0):
        strings = [s for p, (s, _) in zip(pitches, shape, strict=True) if p in grip]
        if len(strings) == len(grip) and max(strings) - min(strings) == len(grip) - 1:
            return True
    return False


def paired_stroke(obs, k, main, supported, left, right, concurrent):
    """A short brush across two strings can leave the rest ringing."""
    if "stereo" not in obs or main not in left & right:
        return None
    from direct_guitar import phase_attack

    candidates = []
    for p, (h, peak) in supported.items():
        if abs(k - h) > 2 or peak < 0.5 or p % 12 == main % 12:
            continue
        col = obs["onset"][:, p - 21]
        if peak - max(col[h - 4], col[h + 4]) < 0.15:
            continue
        if concurrent and not (
            phase_attack(obs["stereo"], h, p)
            or rising_partials(obs["waveform"], h, p, concurrent | {main})
        ):
            continue
        candidates.append(p)
    if len(candidates) == 1 and phase_attack(obs["stereo"], k, main):
        return candidates[0]
    return None


def apply_pairs(played, pairs, other):
    """Re-strike a neighboring string only in the actual held position."""
    from playable_preview import playable

    if not pairs:
        return {}
    reattacks = {}
    rows = [list(g) for _, g in itertools.groupby(played, key=lambda n: n[0])]
    active = []
    for i, row in enumerate(rows):
        t = row[0][0]
        active = [n for n in active if n[1] > t]
        active.extend(row)
        if t not in pairs or len(row) != 1 or i == 0 or i + 1 == len(rows):
            continue
        main, p, velocity, end = pairs[t]
        if row[0][2] != main or any(
            abs(t - a) < 0.075 and q == p for a, _, q, _ in other
        ):
            continue
        left, right = [{n[2]: n for n in rows[j]} for j in (i - 1, i + 1)]
        if any(
            q not in left or q not in right or left[q][4:] != right[q][4:]
            for q in (main, p)
        ):
            continue
        s, fret = left[p][4:]
        if row[0][4:] != left[main][4:] or abs(row[0][4] - s) != 1:
            continue
        held = [(n[2], n[4], n[5]) for n in active if n is not left[p]]
        if not playable(held + [(p, s, fret)]):
            continue
        end = min(end, rows[i + 1][0][0])
        if end - t < 0.055:
            continue
        left[p][1] = min(left[p][1], t)
        reattacks[left[p][0], p] = t
        played.append([t, end, p, velocity, s, fret])
    played.sort(key=lambda n: n[0])
    return reattacks


def complete_brushes(hands, obs, tuning, *, extra=(), pairs=None):
    """Check isolated strings inside a strummed phrase against both neighbors."""
    onset, frame = obs["onset"], obs["frame"]
    result = []
    for role, hand in enumerate(hands):
        rows = [
            (t, {p for _, p, _ in group})
            for t, group in itertools.groupby(sorted(hand), key=lambda x: x[0])
        ]
        other = [(a, p) for a, p, _ in hands[1 - role]]
        other.extend((a, p) for a, _, p, _ in extra)
        additions = []
        for i in range(1, len(rows) - 1):
            t, keys = rows[i]
            if len(keys) != 1:
                continue
            u, left = rows[i - 1]
            v, right = rows[i + 1]
            if min(len(left), len(right)) < 3 or max(t - u, v - t) > 0.5:
                continue
            if not any(
                0 <= j < len(rows) and len(rows[j][1]) >= 3 and abs(rows[j][0] - t) <= 1
                for j in (i - 2, i + 2)
            ):
                continue
            common = left & right
            # At a chord change a fretted note can move while other strings
            # are struck again. Never propose the moving voice itself.
            transition = not keys <= common
            if not keys <= (left | right) or not common - keys:
                continue
            concurrent = {p for a, p in other if abs(t - a) < 0.075}
            if concurrent and (keys & concurrent or "stereo" not in obs):
                continue
            k = round(t * 100)
            if k < 8 or k + 9 >= len(onset):
                continue
            # The neighboring grips only nominate strings. Each needs a
            # new local onset peak and pitch support after the pick.
            supported = {}
            for p in sorted(common - keys - concurrent):
                col = onset[:, p - 21]
                h = k - 4 + int(col[k - 4 : k + 5].argmax())
                peak = col[h]
                if peak < 0.4 or peak < col[h - 4 : h + 5].max():
                    continue
                if frame[h : h + 6, p - 21].mean() < 0.55:
                    continue
                if peak < max(col[h - 4], col[h + 4]) + 0.08:
                    continue
                supported[p] = (h, peak)
            grip = tuple(sorted(keys | supported.keys()))
            if not supported or len({p % 12 for p in grip}) < 2:
                continue
            # A brush should be possible across adjacent strings, without
            # re-fingering the chord to reach an isolated high string.
            full = len(supported) >= 2 and adjacent_strings(grip, grip, tuning)
            renewed = (
                full
                and not (concurrent or transition)
                and any(
                    rising_partials(obs["waveform"], h, p, keys)
                    or obs["offset"][h - 4 : h + 5, p - 21].max() >= 0.5
                    for p, (h, _) in supported.items()
                )
            )
            if full and not renewed and "stereo" in obs:
                from direct_guitar import phase_attack

                # Under compression a new stroke can leave the level steady.
                # Require a phase break and coincident, distinct onset peaks.
                sharp = [
                    (h, p)
                    for p, (h, peak) in supported.items()
                    if peak >= 0.5
                    and peak - max(onset[h - 4, p - 21], onset[h + 4, p - 21]) >= 0.15
                ]
                renewed = (
                    len(sharp) >= 2
                    and max(h for h, _ in sharp) - min(h for h, _ in sharp) <= 4
                    and phase_attack(obs["stereo"], k, next(iter(keys)))
                )
                if transition and renewed:
                    # A fill between two chords can share a note with one of
                    # them. Require tightly aligned peaks and an unchanged
                    # placement of the repeated strings in that chord.
                    renewed = (
                        len(sharp) == len(supported)
                        and all(abs(h - k) <= 2 for h, _ in sharp)
                        and any(
                            adjacent_strings(grip, chord, tuning)
                            for chord in (left, right)
                        )
                    )
                # A simultaneous melody can cause a broadband transient.
                # Look for two disjoint lines across the neighboring strokes.
                if concurrent and renewed:
                    flank = [
                        {p for a, p in other if abs(a - at) < 0.075} for at in (u, v)
                    ]
                    independent = (
                        min(t - u, v - t) >= 0.1
                        and not (set(grip) & (flank[0] | flank[1]))
                        and all(
                            any(abs(p - q) <= 5 for q in side)
                            for side in flank
                            for p in concurrent
                        )
                        and all(abs(h - k) <= 2 for h, _ in sharp)
                    )
                    renewed = len(sharp) == len(supported) and (
                        independent
                        or all(
                            phase_attack(obs["stereo"], h, p)
                            or rising_partials(obs["waveform"], h, p, keys | concurrent)
                            for h, p in sharp
                        )
                    )
            if not renewed:
                if pairs is None:
                    continue
                second = paired_stroke(
                    obs, k, next(iter(keys)), supported, left, right, concurrent
                )
                if second is None:
                    continue
                pairs[role][t] = (
                    next(iter(keys)),
                    second,
                    0.3 + 0.55 * float(supported[second][1]),
                )
                continue
            additions.extend(
                (t, p, 0.3 + 0.55 * float(peak)) for p, (_, peak) in supported.items()
            )
        result.append(additions)
    # Do not assign a newly inferred string to both hands. If both
    # proposed it, leave the two original attacks intact.
    conflicts = [set(), set()]
    if pairs is not None:
        for role, pending in enumerate(pairs):
            for a, (_, p, _) in list(pending.items()):
                if any(p == q and abs(a - b) < 0.075 for b, q, _ in result[1 - role]):
                    del pending[a]
                for b, (_, q, _) in pairs[1 - role].items():
                    if p == q and abs(a - b) < 0.075:
                        conflicts[role].add(a)
        for role, times in enumerate(conflicts):
            for t in times:
                pairs[role].pop(t, None)
    for a, p, _ in result[0]:
        for b, q, _ in result[1]:
            if p == q and abs(a - b) < 0.075:
                conflicts[0].add(a)
                conflicts[1].add(b)
    return [
        sorted(hand + [n for n in result[role] if n[0] not in conflicts[role]])
        for role, hand in enumerate(hands)
    ]


def rising_partials(wave, frame, pitch, simultaneous):
    """Compare equal 80 ms windows, excluding harmonics of both hands."""
    t = frame * 160
    if t < 1280 or t + 1280 > len(wave):
        return False
    freq = 440 * 2 ** ((pitch - 69) / 12)
    bins = np.rint(freq * np.arange(1, 11) * 4096 / 16000).astype(int)
    other = 440 * 2 ** ((np.asarray(list(simultaneous)) - 69) / 12)
    shared = (other[:, None] * np.arange(1, 21) * 4096 / 16000).ravel()
    keep = np.all(abs(bins[:, None] - shared) > 6, axis=1) & (bins < 2045)
    if not keep.any():
        return False
    segment = wave[t - 1280 : t + 1280].reshape(2, 1280)
    z = abs(rfft(segment * np.hanning(1280).astype("f"), 4096))
    before, after = z[:, bins[keep, None] + np.arange(-2, 3)].max(2)
    return np.count_nonzero(after > 1.5 * before) * 2 > len(after)


def restore_strings(hands, obs, pulse, tuning, *, extra=()):
    """A nearby chord can propose a pitch. Only the string's attack can add it."""
    onset = obs["onset"]
    occupied = {}
    for hand in hands:
        for t, p, _ in hand:
            occupied.setdefault(round(t * 100), set()).add(p)
    for t, _, p, _ in extra:
        occupied.setdefault(round(t * 100), set()).add(p)
    output = []
    for hand in hands:
        rows = [
            (t, {p for _, p, _ in group})
            for t, group in itertools.groupby(hand, key=lambda x: x[0])
        ]
        result = list(hand)
        for i, (t, keys) in enumerate(rows):
            if len(keys) >= 6:
                continue
            nearby = [
                c
                for u, c in rows[max(0, i - 10) : i + 11]
                if u != t
                and abs(u - t) <= 2 * pulse
                and len(c) >= 2
                and len(c & keys) >= min(2, len(keys))
            ]
            if not nearby:
                continue
            k = round(t * 100)
            recent = set().union(*(occupied.get(h, ()) for h in range(k - 8, k + 9)))
            candidates = set().union(*nearby) - recent
            if not candidates:
                continue
            simultaneous = set().union(
                *(occupied.get(h, ()) for h in range(k - 7, k + 8))
            )
            grip = set(keys)
            for p in sorted(candidates):
                col = onset[:, p - 21]
                first = max(0, k - 4)
                h = first + int(col[first : k + 5].argmax())
                strength = col[h]
                if strength < 0.3 or strength < col[max(0, h - 6) : h + 7].max():
                    continue
                if not placements(tuple(sorted(grip | {p})), tuning, 0):
                    continue
                if not rising_partials(obs["waveform"], h, p, simultaneous):
                    continue
                grip.add(p)
                occupied[k].add(p)
                result.append((t, p, 0.3 + 0.55 * float(strength)))
        output.append(sorted(result))
    return output
