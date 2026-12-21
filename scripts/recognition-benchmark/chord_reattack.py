"""Verify faint re-attacks within previously heard guitar shapes."""

import itertools

import numpy as np
from playing_position import placements
from scipy.fft import rfft


def picking_phrases(parts, stereo, protected=()):
    """Compare fresh partials across both staves in locally regular picking runs."""
    rows = []
    for t, role, n in sorted((n[0], i, n) for i, hand in enumerate(parts) for n in hand):
        if not rows or t - rows[-1][0][1][0] > .055:
            rows.append([])
        rows[-1].append((role, n))
    if len(rows) < 9:
        return parts
    times = np.array([row[0][1][0] for row in rows])
    sizes = np.array(list(map(len, rows)))
    guard = {(n[0], n[2]) for n in protected}
    window = np.hanning(1280).astype("f")
    runs = []
    for i in range(len(rows)):
        lo, hi = max(0, i - 16), min(len(rows), i + 17)
        steps = np.diff(times[lo:hi])
        step = np.median(steps)
        local = sizes[lo:hi]
        runs.append(np.mean(abs(steps - step) < .2 * step) >= .8
                    and np.mean(local == 1) >= .2 and np.mean(local >= 3) < .35)
    # A minority of scattered upper strings is not enough to infer another
    # player. Keep distinct sources, protected lines and sustained solos.
    solo_times = [t for t, *_ in parts[1]]
    isolated = [r[0][1][0] for r in rows if all(role for role, _ in r)]
    outside = [row[0][1][0] for row, run in zip(rows, runs, strict=True)
               if not run and all(role for role, _ in row)]
    independent = any(b - a < 1 for a, b in zip(outside, outside[3:], strict=False))
    single = (not guard and not independent and np.mean(runs) > .5
              and len(solo_times) < .2 * len(parts[0]) and len(isolated) < .2 * len(rows))
    if not single:
        return parts
    result = [[], []]
    last = {}
    for i, row in enumerate(rows):
        k = round(times[i] * 16000)
        chosen = row
        if runs[i] and len(row) > 1 and 1440 <= k <= len(stereo) - 1440:
            clips = np.stack([stereo[k-1440:k-160], stereo[k+160:k+1440]])
            z = np.linalg.norm(rfft(clips * window[None, :, None], 4096, axis=1), axis=2)
            pitches = np.array([n[2] for _, n in row])
            freq = 440 * 2 ** ((pitches - 69) / 12)
            bins = np.rint(freq[:, None] * np.arange(1, 7) * 4096 / 16000).astype(int)
            bands = z[:, (bins[:, :, None] + np.arange(-2, 3)).clip(0, 2048)].max(3)
            bands[:, bins > 2048] = 0
            before, after = bands
            growth = np.maximum(after - before, 0)
            strength = np.linalg.norm(growth, axis=1) / np.maximum(
                np.linalg.norm(after, axis=1), .1 * np.linalg.norm(after) + 1e-9
            )
            winner = int(strength.argmax())
            chosen = []
            for j, item in enumerate(row):
                _, note = item
                # Keep a brush accent when several partials rise together.
                renewed = (after[j] > 1.4 * before[j]) & (after[j] > .1 * after[j].max())
                if j == winner or (len(row) >= 3 and renewed.sum() >= 3
                                   and strength[j] >= .8 * strength[winner]):
                    chosen.append(item)
                elif note[2] in last:
                    index = last[note[2]]
                    a, b, p, v = result[0][index]
                    if b >= note[0] - .04:
                        result[0][index] = (a, max(b, note[1]), p, v)
        for _, n in chosen:
            last[n[2]] = len(result[0])
            result[0].append(n)
    return result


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


def pick_sustains(hand, source, other=(), *, shadows=None):
    """Let previously picked strings ring under a fresh, independent pluck."""
    if not hand or "stereo" not in source or "offset" not in source:
        return hand
    rows = [list(g) for _, g in itertools.groupby(hand, key=lambda n: n[0])]
    kept = []
    last = {}
    concurrent = {round(t * 100) for t, *_ in other}
    stereo = source["stereo"]
    window = np.hanning(1280).astype("f")
    for i, row in enumerate(rows):
        t = row[0][0]
        k = round(t * 100)
        j = k * 160
        pitches = [p for _, p, _ in row]
        if 2 <= len(row) <= 4 and 1280 <= j <= len(stereo) - 1280:
            nearby = [r for r in rows[max(0, i - 8) : i + 9] if abs(r[0][0] - t) < 2]
            singles = [r[0][1] for r in nearby if len(r) == 1]
            # Alternating pairs can be successive picks over one ringing
            # string. A repeated block chord is a different gesture.
            shapes = [{p for _, p, _ in r} for r in nearby]
            pairs = {tuple(sorted(s)) for s in shapes if len(s) == 2}
            varied = len(pairs) >= 3 and any(
                len({q for pair in pairs if p in pair for q in pair}) >= 4
                for p in pitches
            )
            neighbors = [
                {p for _, p, _ in rows[h]}
                for h in (i - 1, i + 1)
                if 0 <= h < len(rows) and abs(rows[h][0][0] - t) <= 0.5
            ]
            if (
                (varied or (len(singles) >= 3 and set(singles).intersection(pitches)))
                and not any(jj in concurrent for jj in range(k - 6, k + 7))
                and not any(
                    len(s) >= 3 and len(s.intersection(pitches)) >= 2 for s in neighbors
                )
                and sum(len(r) >= 3 for r in nearby) * 2 < len(nearby)
            ):
                offsets = {
                    p: source["offset"][k - 5 : k + 4, p - 21].max()
                    for p in pitches
                    if p in last
                    and 8 <= k - last[p] <= 100
                    and source["frame"][last[p] + 4 : k + 3, p - 21].min() >= 0.6
                }
                if offsets:
                    echoes = set()
                    stale = faint_strings(
                        stereo[j - 1280 : j + 1280], window, pitches, echoes
                    )
                    drop = {p for p in stale if offsets.get(p, 1) < 0.4}
                    if shadows is not None:
                        for p in stale:
                            # An ambiguous release is only overridden when
                            # both the bass and its octave decay together.
                            if (
                                offsets.get(p, 1) < 0.6
                                and p + 12 in echoes
                                and p + 12 not in singles
                            ):
                                drop.add(p)
                                shadows[t, p + 12] = p
                    row = [n for n in row if n[1] not in drop]
        kept.extend(row)
        for _, p, _ in row:
            last[p] = k
    return kept


def merge_sustains(notes, source, other):
    """After routing, extend a held note instead of repeating it on a new pick."""
    hand = [(t, p, v) for t, _, p, v in notes]
    shadows = {}
    keep = {(t, p) for t, p, _ in pick_sustains(hand, source, other, shadows=shadows)}
    if not shadows and len(keep) == len(notes):
        return notes
    merged = set()
    last = {}
    result = []
    for note in notes:
        t, end, p, _ = note
        if (t, p) not in keep and p in last:
            i = last[p]
            start, stop, _, velocity = result[i]
            if stop >= t - 0.01:
                result[i] = (start, max(end, stop), p, velocity)
                merged.add((t, p))
                continue
        last[p] = len(result)
        result.append(note)
    if shadows:
        result = [n for n in result if (n[0], shadows.get((n[0], n[2]))) not in merged]
    return result


def faint_strings(clip, window, pitches, echoes=None):
    """Compare attack energy outside harmonics shared with the other strings."""
    frames = clip.reshape(2, len(window), 2) * window[None, :, None]
    channels = rfft(frames, 4096, axis=1)
    spectrum = np.linalg.norm(channels, axis=2)
    freq = 440 * 2 ** ((np.array(pitches) - 69) / 12)
    partials = freq[:, None] * np.arange(1, 13)
    bins = np.rint(partials * 4096 / 16000).astype(int)
    indices = (bins[:, :, None] + np.arange(-2, 3)).clip(0, 2048)
    mag = spectrum[:, indices].max(axis=3)
    unique = partials < 7500
    for i in range(len(freq)):
        others = np.delete(freq, i)
        nearest = np.maximum(1, np.rint(partials[i, :, None] / others)) * others
        unique[i] &= np.all(
            abs(partials[i, :, None] - nearest)
            > np.maximum(16, 0.015 * partials[i, :, None]),
            axis=1,
        )
    growth = np.linalg.norm(np.maximum(0, mag[1] - 1.1 * mag[0]) * unique, axis=1)
    level = np.linalg.norm(mag * unique, axis=2)
    if growth.max() < 0.15 * np.linalg.norm(mag[1]):
        return set()
    # A fresh fundamental can coincide with a decaying upper partial.
    # A centered attack may also be masked by a ringing side component.
    center = abs(channels[:, indices[:, 0]].mean(axis=-1)).max(axis=2)
    center_pick = (center[1] > 1.35 * center[0]) & (center[1] > 0.2 * mag[1, :, 0])
    faded = (
        unique.any(axis=1)
        & ~center_pick
        & (growth < 0.25 * growth.max())
        & (level[1] <= 1.35 * level[0])
        & (mag[1, :, 0] <= 1.35 * mag[0, :, 0])
    )
    # All the octave's harmonics coincide with even partials of the bass.
    # Require a pre-existing octave peak and check its own partials for
    # renewed energy. A separate treble attack must survive this test.
    if echoes is not None:
        for i, p in enumerate(pitches):
            if p - 12 not in pitches or center_pick[i] or unique[i].any():
                continue
            # Ignore partials also explained by the other new picks.
            other = freq[~np.isin(pitches, [p, p - 12])]
            targets = partials[i, :6, None]
            nearest = np.maximum(1, np.rint(targets / other)) * other
            distinct = np.all(
                abs(targets - nearest) > np.maximum(16, 0.015 * targets), axis=1
            )
            if not distinct[0] or distinct.sum() < 2:
                continue
            before, after = mag[:, i, :6][:, distinct]
            if (
                before[0] > 0.05 * mag[0].max()
                and after[0] <= 1.1 * before[0]
                and np.linalg.norm(np.maximum(0, after - before))
                < 0.15 * np.linalg.norm(before)
            ):
                echoes.add(p)
    return {p for p, weak in zip(pitches, faded, strict=True) if weak}


def strings_renewed(stereo, k, pitches):
    """Compare each proposed fundamental with its own pre-pick level."""
    window = 1280
    start = k * 160
    if start < window or start + window > len(stereo) or not pitches:
        return False
    frames = stereo[start - window : start + window].reshape(2, window, 2)
    spec = rfft(frames * np.hanning(window).astype("f")[None, :, None], 8192, axis=1)
    freq = 440 * 2 ** ((np.array(sorted(pitches)) - 69) / 12)
    bins = np.rint(freq * 8192 / 16000).astype(int)
    power = np.sum(abs(spec[:, bins[:, None] + np.arange(-2, 3)]) ** 2, axis=-1)
    before, after = power.max(axis=-1)
    return bool(np.any((after > before) & (after > 0.01 * after.max())))


def connected_sweep(chord, peaks, main, tuning):
    """Find the continuous stroke around the pick in a compact chord shape."""
    from playable_preview import grip_cost

    pitches = tuple(sorted(chord))
    shapes = placements(pitches, tuning, 0)
    if not shapes:
        return set()

    def effort(shape):
        frets = [f for _, f in shape if f] or [0]
        return (
            grip_cost(pitches, shape)
            + 0.025 * min(frets)
            + 0.06 * (max(frets) - min(frets)) ** 2
        )

    shape = min(shapes, key=effort)
    strings = {s: p for p, (s, _) in zip(pitches, shape, strict=True)}
    anchor = shape[pitches.index(main)][0]
    sweep = {main}
    for step in (-1, 1):
        s = anchor + step
        while strings.get(s) in peaks:
            sweep.add(strings[s])
            s += step
    return sweep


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


def keep_moving_string(played):
    """Keep a semitone resolution on its fretted string across repeated strokes."""
    from playable_preview import playable

    rows = [list(g) for _, g in itertools.groupby(played, key=lambda n: n[0])]
    held = []
    for left, row, right in zip(rows, rows[1:], rows[2:]):
        t, end = row[0][0], right[0][0]
        held = [n for n in held + left if n[1] > t]
        if min(len(left), len(row), len(right)) < 3 or end - left[0][0] > 0.75:
            continue
        before = {n[2]: n[4:] for n in left}
        after = {n[4]: n[2] for n in right}
        for note in row:
            pitch = note[2]
            if note[5] or pitch not in before or note[1] <= end:
                continue
            s, fret = before[pitch]
            if not fret or abs(after.get(s, pitch) - pitch) != 1:
                continue
            rest = [n for n in row if n is not note]
            if not all(
                before.get(n[2]) == n[4:] and after.get(n[4]) == n[2] for n in rest
            ):
                continue
            strings = {n[4] for n in rest}
            if not min(strings) < s < max(strings) or max(strings) - min(
                strings
            ) + 1 != len(row):
                continue
            if playable([(n[2], *n[4:]) for n in held + rest] + [(pitch, s, fret)]):
                note[1] = end
                note[4:] = [s, fret]
                break


def join_split_brush(rows, onset, other, tuning):
    """Rejoin an outer string separated from a repeated grip by onset grouping."""
    joined = {}
    for i in range(1, len(rows) - 2):
        u, left = rows[i - 1]
        a, first = rows[i]
        b, second = rows[i + 1]
        v, right = rows[i + 2]
        if (
            left != right
            or min(len(first), len(second)) != 1
            or max(len(first), len(second)) < 3
            or first & second
            or first | second != left
            or b - a > 0.09
            or b - a >= min(a - u, v - b)
            or v - u > 1
        ):
            continue
        single = first if len(first) == 1 else second
        p = next(iter(single))
        if p not in (min(left), max(left)) or any(
            a - 0.075 < at < b + 0.075 for at, _ in other
        ):
            continue
        if connected_sweep(left, left, p, tuning) != left:
            continue
        k, j = round(a * 100), round(b * 100)
        if k < 3 or j + 3 >= len(onset):
            continue
        # A bass pick followed by a real chord has two distinct onset times.
        # Require the dominant peaks to form one cluster in the raw model.
        patch = onset[k - 2 : j + 3, np.array(sorted(left)) - 21]
        peaks = patch.argmax(0) + k - 2
        if patch.max(0).min() < 0.3 or np.ptp(peaks) > 4:
            continue
        at = round(float(np.median(peaks))) / 100
        if a <= at <= b:
            joined[a] = joined[b] = at
    return joined


def complete_brushes(hands, obs, tuning, *, extra=(), pairs=None):
    """Check isolated strings inside a strummed phrase against both neighbors."""
    result = []
    ringing_by_hand = []
    aligned = []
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
        joined = join_split_brush(rows, onset, other, tuning)
        if joined:
            hand = sorted((joined.get(t, t), p, v) for t, p, v in hand)
            rows = [
                (t, {p for _, p, _ in group})
                for t, group in itertools.groupby(hand, key=lambda n: n[0])
            ]
        aligned.append(hand)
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
            # The moving note identifies one side of a chord change. Only
            # consider that side as a whole, never a union of two grips.
            side = left if keys <= left else right
            change = transition and not concurrent and "stereo" in obs
            candidates = side if change else common
            for p in sorted(candidates - keys - concurrent):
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
            if change:
                main = next(iter(keys))
                sweep = connected_sweep(side, together, main, tuning)
                if (
                    len(together) >= 3
                    and len(sweep) >= 3
                    and len(supported) >= 2
                    and supported.keys() <= together.keys()
                    and all(abs(h - k) <= 1 for h, _ in together.values())
                    and onset[k - 1 : k + 2, main - 21].max() >= 0.5
                    and len({p % 12 for p in sweep}) >= 3
                ):
                    if not strings_renewed(obs["stereo"], k, sweep - keys):
                        continue
                    additions.extend(
                        (t, p, 0.3 + 0.55 * float(peak))
                        for p, (_, peak) in together.items()
                        if p in sweep
                    )
                    continue
                supported = {p: hit for p, hit in supported.items() if p in common}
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
                            and (
                                pick_transient(obs["stereo"], k)
                                or (
                                    left == right
                                    and len(together) >= 3
                                    and onset[k - 1 : k + 2, main - 21].max() >= 0.5
                                )
                            )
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
        for role, hand in enumerate(aligned)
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
