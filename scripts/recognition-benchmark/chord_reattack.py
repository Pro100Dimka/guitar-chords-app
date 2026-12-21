"""Verify faint re-attacks within previously heard guitar shapes."""

import itertools

import numpy as np
from playing_position import placements
from scipy.fft import rfft


def sustained_decay(hands, obs):
    """Suppress apparent re-picks inside a steadily decaying held chord."""
    from scipy.ndimage import minimum_filter1d

    if not any(hands) or "stereo" not in obs:
        return hands
    # A half-open 50 ms block contains five model frames. Find overlapping
    # stretches with three continuously voiced strings before measuring audio.
    frame = obs["frame"]
    stereo = obs["stereo"]
    n = min(len(frame) // 5, len(stereo) // 800)
    width = 40
    if n < width:
        return hands
    floor = frame[: n * 5].reshape(n, 5, -1).min(1)
    sustained = minimum_filter1d(floor, width, axis=0)[width // 2 : n - width // 2 + 1]
    starts = np.flatnonzero((sustained >= 0.65).sum(1) >= 3)
    if not len(starts):
        return hands
    # A strummed grip, even at low level, interrupts a putative decay.
    strokes = np.zeros(n, dtype=bool)
    for hand in hands:
        for t, notes in itertools.groupby(sorted(hand), key=lambda note: note[0]):
            j = round(t * 100) // 5
            if j < n and len({p for _, p, _ in notes}) >= 3:
                strokes[j] = True
    blocks = stereo[: n * 800].reshape(n, -1, 2)
    ids = np.unique(starts[:, None] + np.arange(width))
    energy = np.zeros((n, 2))
    audio = blocks[ids]
    energy[ids, 0] = np.linalg.norm(audio, axis=(1, 2))
    energy[ids, 1] = np.linalg.norm(np.diff(audio, axis=1), axis=(1, 2))
    decay = np.zeros(n, dtype=bool)
    for i in starts:
        if strokes[i : i + width].any():
            continue
        # Do not mistake a fading phrase over sustained bass strings for
        # a static chord. Check for newly voiced pitches throughout the span.
        voices = floor[i : i + width]
        if np.any((voices.max(0) > 0.75) & (voices.min(0) < 0.2)):
            continue
        segment = energy[i : i + width]
        # Both the sound and its high-frequency content must fall. A fresh
        # pick can show up in just one of the two envelopes.
        if np.any(segment[-5:].mean(0) >= 0.72 * segment[:5].mean(0)):
            continue
        smooth = segment[:-1] + segment[1:]
        if np.any(smooth[2:] > 1.28 * smooth[:-2]):
            continue
        decay[i + 2 : i + width - 2] = True
    if not decay.any():
        return hands
    return [_keep_picks(hand, obs, decay, energy) for hand in hands]


def _keep_picks(onsets, obs, decay, energy):
    frame = obs["frame"]
    kept = []
    previous = {}
    for note in sorted(onsets):
        t, p, _ = note
        k, col = round(t * 100), p - 21
        j = k // 5
        if (
            j < len(decay)
            and decay[j]
            and p in previous
            and k - previous[p] >= 8
            and frame[previous[p] + 5 : k + 4, col].min() >= 0.62
            and obs["onset"][k - 3 : k + 4, col].max() < 0.7
            and np.all(energy[j : j + 2].mean(0) <= 1.15 * energy[j - 2 : j].mean(0))
        ):
            continue
        kept.append(note)
        previous[p] = k
    return kept


def adjacent_strings(grip, chord, tuning):
    """Can a pick sweep the requested strings without changing the grip?"""
    pitches = tuple(sorted(chord))
    for shape in placements(pitches, tuning, 0):
        strings = [s for p, (s, _) in zip(pitches, shape, strict=True) if p in grip]
        if len(strings) == len(grip) and max(strings) - min(strings) == len(grip) - 1:
            return True
    return False


def held_string(obs, u, t, pitch):
    """Reject a weak retrigger only when the previous string never stopped."""
    from direct_guitar import phase_attack

    k, j = round(t * 100), pitch - 21
    first = round(u * 100) + 5
    if first >= k or k < 12 or k + 12 >= len(obs["frame"]):
        return False
    if (
        obs["onset"][k - 4 : k + 5, j].max() >= 0.55
        or obs["frame"][first : k + 5, j].min() < 0.65
        or obs["offset"][first : k + 5, j].max() >= 0.35
        or phase_attack(obs["stereo"], k, pitch)
        or rising_partials(obs["waveform"], k, pitch, set())
    ):
        return False
    # Even a muted brush can have a brief bright pick transient.
    clip = obs["stereo"][(k - 8) * 160 : (k + 5) * 160]
    if len(clip) != 13 * 160:
        return False
    blocks = clip.reshape(13, 160, 2)
    for x in (blocks, np.diff(blocks, axis=1)):
        level = np.linalg.norm(x, axis=(1, 2))
        if level[5:].max() >= 1.35 * np.median(level[:5]):
            return False
    return True


def paired_stroke(obs, k, main, supported, left, right, concurrent):
    """A short brush across two strings can leave the rest ringing."""
    if "stereo" not in obs or main not in left & right:
        return None
    from direct_guitar import phase_attack

    candidates = []
    for p, (h, peak) in supported.items():
        if abs(k - h) > 2 or p % 12 == main % 12:
            continue
        col = obs["onset"][:, p - 21]
        if peak - max(col[h - 4], col[h + 4]) < 0.15:
            continue
        if (concurrent or peak < 0.5) and not (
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


def pick_transient(stereo, k):
    """Check for a brief broadband pick above the local ringing level."""
    if k < 8 or (k + 8) * 160 > len(stereo):
        return False
    blocks = stereo[(k - 8) * 160 : (k + 8) * 160].reshape(16, 160, 2)
    brightness = np.linalg.norm(np.diff(blocks, axis=1), axis=(1, 2))
    return brightness[6:11].max() > 1.35 * max(
        np.median(brightness[:6]), np.median(brightness[11:])
    )


def complete_brushes(hands, obs, tuning, *, extra=(), pairs=None):
    """Check isolated strings inside a strummed phrase against both neighbors."""
    result = []
    ringing_by_hand = []
    sources = obs.get("sources", (obs, obs))
    for role, hand in enumerate(hands):
        # A peak in the other stereo part cannot complete this player's grip.
        obs = sources[role]
        onset, frame = obs["onset"], obs["frame"]
        rows = [
            (t, {p for _, p, _ in group})
            for t, group in itertools.groupby(sorted(hand), key=lambda x: x[0])
        ]
        other = [(a, p) for a, p, _ in hands[1 - role]]
        other.extend((a, p) for a, _, p, _ in extra)
        additions = []
        ringing = set()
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
            if not keys <= (left | right):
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
            together = {}
            for p in sorted(common - keys - concurrent):
                col = onset[:, p - 21]
                h = k - 4 + int(col[k - 4 : k + 5].argmax())
                peak = col[h]
                if peak < 0.3 or peak < col[h - 4 : h + 5].max():
                    continue
                if frame[h : h + 6, p - 21].mean() < 0.55:
                    continue
                if peak < max(col[h - 4], col[h + 4]) + 0.08:
                    continue
                if peak >= 0.4:
                    supported[p] = (h, peak)
                if abs(h - k) <= 2 and peak - max(col[h - 4], col[h + 4]) >= 0.15:
                    together[p] = (h, peak)
            # A compressed brush can produce several individually weak
            # peaks. Only restore a connected sweep in the unchanged grip.
            if (
                len(together) >= 2
                and not transition
                and not concurrent
                and "stereo" in obs
                and supported.keys() <= together.keys()
            ):
                from direct_guitar import phase_attack

                main = next(iter(keys))
                sweep = keys | together.keys()
                if (
                    len({p % 12 for p in sweep}) >= 2
                    and adjacent_strings(sweep, left, tuning)
                    and adjacent_strings(sweep, right, tuning)
                    and (
                        (
                            phase_attack(obs["stereo"], k, main)
                            and any(
                                phase_attack(obs["stereo"], h, p)
                                or rising_partials(obs["waveform"], h, p, sweep - {p})
                                for p, (h, _) in together.items()
                            )
                        )
                        or (
                            len(supported) >= 2
                            and len({p % 12 for p in sweep}) >= 3
                            and all(abs(h - k) <= 1 for h, _ in together.values())
                            and pick_transient(obs["stereo"], k)
                        )
                    )
                ):
                    additions.extend(
                        (t, p, 0.3 + 0.55 * float(peak))
                        for p, (_, peak) in together.items()
                    )
                    continue
            grip = tuple(sorted(keys | supported.keys()))
            if (
                not supported
                and not transition
                and "stereo" in obs
                and "offset" in obs
                and "waveform" in obs
                and held_string(obs, u, t, next(iter(keys)))
            ):
                ringing.add(t)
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
        ringing_by_hand.append(ringing)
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
        sorted(
            [n for n in hand if n[0] not in ringing_by_hand[role]]
            + [n for n in result[role] if n[0] not in conflicts[role]]
        )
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
