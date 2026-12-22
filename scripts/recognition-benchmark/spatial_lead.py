"""Recover a masked line only with independent spatial and harmonic evidence."""

import itertools

import numpy as np
from scipy.signal import istft, stft


def reflected_sources(x, pan, coherence, frames, count):
    """Use a soft spectral mask when reflections spread two distinct pan modes."""
    lo, hi = np.percentile(pan, [20, 80])
    for _ in range(5):
        if hi - lo < 0.24:
            return None
        right = pan > (lo + hi) / 2
        if min(right.mean(), 1 - right.mean()) < 0.1:
            return None
        lo, hi = np.median(pan[~right]), np.median(pan[right])
    radius = (hi - lo) / 4
    if hi - lo < 0.24 or np.mean(abs(pan - (lo + hi) / 2) < radius) >= 0.25:
        return None
    active = []
    for center, members in ((lo, ~right), (hi, right)):
        near = abs(pan - center) < radius
        if np.mean(near[members]) < 2 / 3 or np.median(coherence[members]) < 0.9:
            return None
        active.append(np.bincount(frames[near], minlength=count) > 0)
    if np.sum(active[0] & active[1]) < max(4, np.sum(active[0] | active[1]) / 4):
        return None
    _, _, z = stft(x.T, nperseg=2048, noverlap=1536)
    mid = (z[0] + z[1]) * 0.5
    side = (z[1] - z[0]) * 0.5
    a, b = abs(mid * hi - side) ** 2, abs(side - mid * lo) ** 2
    weight = a / (a + b + 1e-12)
    first = istft(mid * weight, nperseg=2048, noverlap=1536)[1][: len(x)]
    return first, x.mean(1) - first


def comparable_partials(source, other, k, pitch):
    # Compare levels before separate model normalization. A real unison may
    # have two strong attacks, while a reflection is usually much weaker.
    y = np.stack([o["stereo"][k * 160 : k * 160 + 1600, 0] for o in (source, other)])
    z = abs(np.fft.rfft(y * np.hanning(y.shape[1]), 4096))
    bins = np.rint(
        440 * 2 ** ((pitch - 69) / 12) * 4096 / 16000 * np.arange(1, 5)
    ).astype(int)
    h = z[:, bins[:, None] + np.arange(-2, 3)].max(2)
    return np.linalg.norm(h[0]) > 0.5 * np.linalg.norm(h[1])


def remove_spill(rows, source, other):
    """For masked channels, reject a weaker copy of a coincident onset."""
    kept = []
    for t, pitches, info in rows:
        k = round(t * 100)
        band = slice(max(0, k - 6), k + 7)
        keys = []
        for p in pitches:
            own = source["onset"][band, p - 21].max()
            rival = other["onset"][band, p - 21].max()
            if rival <= max(0.3, own) or (
                own > 0.5 and comparable_partials(source, other, k, p)
            ):
                keys.append(p)
        if keys:
            kept.append((t, keys, info))
    return kept


def narrow_sources(x, pan, coherence, frames, count):
    """Invert closely spaced pans only when their measured spread permits it."""
    # At a clean amplitude pan the channel ratio is nearly real. Look for
    # two compact modes and validate each estimate on disjoint frames.
    clean = coherence > .999
    if clean.mean() < .5:
        return None
    values = pan[clean]
    lo, hi = np.percentile(values, [20, 80])
    for _ in range(3):
        if hi <= lo:
            return None
        left = values <= (lo + hi) / 2
        lo, hi = np.median(values[left]), np.median(values[~left])
    gap = hi - lo
    if gap <= 0 or gap >= .24:
        return None
    # Bound noise amplification in the inverse of the mixing matrix.
    if np.linalg.cond([[1 - lo, 1 - hi], [1 + lo, 1 + hi]]) > 32:
        return None
    active = []
    for center in (lo, hi):
        mask = clean & (abs(pan - center) < gap / 10)
        if mask.mean() < .15:
            return None
        for parity in (0, 1):
            sample = pan[mask & (frames % 2 == parity)]
            if len(sample) < 8 or abs(np.median(sample) - center) > gap / 40:
                return None
        active.append(np.bincount(frames[mask], minlength=count) > 0)
    if np.sum(active[0] & active[1]) < max(4, np.sum(active[0] | active[1]) / 4):
        return None
    mid = (x[:, 0] + x[:, 1]) * .5
    side = (x[:, 1] - x[:, 0]) * .5
    a = (mid * float(hi) - side) / float(gap)
    b = mid - a
    # Reject near-cancelling copies such as a stereo widening effect.
    if abs(np.mean(a * b)) > .25 * a.std() * b.std():
        return None
    return a, b


def stereo_sources(x, *, details=None):
    """Invert two stable amplitude pans only when both coexist in the spectrum."""
    from scipy.fft import rfft
    from scipy.signal import find_peaks

    if len(x) < 16000 or not np.any(x):
        return None
    frames = np.lib.stride_tricks.sliding_window_view(x, 2048, axis=0)
    # Sparse probes bound memory even for long recordings.
    probe = frames[:: max(2048, len(x) // 2048)]
    z = rfft(probe * np.hanning(2048).astype("f"), axis=-1)[:, :, 9:512]
    left, right = z[:, 0], z[:, 1]
    energy = abs(left) ** 2 + abs(right) ** 2
    i, j = np.where(
        (energy[:, 1:-1] > energy[:, :-2])
        & (energy[:, 1:-1] > energy[:, 2:])
        & (energy[:, 1:-1] > energy.max(1, keepdims=True) * 0.03)
    )
    if len(i) < 32:
        return None
    a, b = left[i, j + 1], right[i, j + 1]
    pan = (abs(b) - abs(a)) / (abs(b) + abs(a) + 1e-12)
    coherence = (a * b.conj()).real / (abs(a) * abs(b) + 1e-12)
    coherent = coherence >= 0.98
    coherent |= (abs(a) == 0) | (abs(b) == 0)

    def reflected():
        pair = reflected_sources(x, pan, coherence, i, len(z))
        if pair is None:
            return narrow_sources(x, pan, coherence, i, len(z))
        if pair is not None and details is not None:
            details["masked"] = True
        return pair

    hist = np.bincount(np.rint((pan[coherent] + 1) * 50).astype(int), minlength=101)
    peaks = find_peaks(np.r_[0, hist, 0], distance=12)[0] - 1
    if len(peaks) < 2:
        return reflected()
    modes = sorted(peaks, key=lambda k: -hist[k])[:2]
    masks = [coherent & (abs(pan - (k - 50) / 50) < 0.05) for k in modes]
    if min(m.mean() for m in masks) < 0.1 or np.mean(masks[0] | masks[1]) < 0.5:
        return reflected()
    # A single moving guitar or alternating sections are not a duet.
    active = [np.bincount(i[m], minlength=len(z)) > 0 for m in masks]
    if np.sum(active[0] & active[1]) < max(4, np.sum(active[0] | active[1]) / 4):
        return None
    lo, hi = sorted(np.median(pan[m]) for m in masks)
    if hi - lo < 0.24:
        return narrow_sources(x, pan, coherence, i, len(z))
    mid = (x[:, 0] + x[:, 1]) * 0.5
    side = (x[:, 1] - x[:, 0]) * 0.5
    pair = ((mid * hi - side) / (hi - lo), (side - mid * lo) / (hi - lo))
    if min(w.std() for w in pair) < 0.1 * x.std():
        return None
    return pair


def foreground(x):
    if len(x) < 2048 or np.std(x[:, 0] - x[:, 1]) <= 0.25 * np.std(x):
        return None
    _, _, z = stft(x.T, nperseg=2048, noverlap=1664)
    mid = (z[0] + z[1]) * 0.5
    side = (z[0] - z[1]) * 0.5
    w = abs(mid) ** 2 / (abs(mid) ** 2 + abs(side) ** 2 + 1e-12)
    return istft(mid * w**4, nperseg=2048, noverlap=1664)[1][: len(x)]


def independent(x, k, p):
    clip = x[k * 160 : k * 160 + 1920]
    if len(clip) < 960:
        return False
    z = np.fft.rfft(clip * np.hanning(len(clip))[:, None], 4096, axis=0)
    mid = abs(z[:, 0] + z[:, 1])
    side = abs(z[:, 0] - z[:, 1])
    bins = np.rint(440 * 2 ** ((p - 69) / 12) * 4096 / 16000 * np.arange(1, 5)).astype(
        int
    )
    j = bins + np.argmax(mid[bins[:, None] + np.arange(-3, 4)], axis=1) - 3
    peaks = mid[j]
    if peaks[0] < 0.15 * mid.max() or np.linalg.norm(side) < 0.35 * np.linalg.norm(mid):
        return False
    distinct = (peaks > 1.65 * side[j]) & (peaks > 0.08 * mid.max())
    return bool(distinct[0] and distinct.sum() >= 2)


def recover(obs, hits, primary):
    """Keep supported phrases only, with no near-unison duplicates or ringing."""
    frame = obs["frame"]
    present = np.zeros_like(frame, dtype=bool)
    for k, p, _ in primary:
        present[max(k - 10, 0) : k + 11, p - 22 : p - 19] = True
    candidates = []
    for k, p, v in hits:
        if p < 55 or present[k, p - 21] or frame[k : k + 8, p - 21].max() > 0.42:
            continue
        if not independent(obs["stereo"], k, p):
            continue
        if candidates and k - candidates[-1][0] < 7:
            if v > candidates[-1][2]:
                candidates[-1] = (k, p, v)
        else:
            candidates.append((k, p, v))
    times = np.array([k for k, _, _ in candidates])
    return [
        (k, p, v)
        for k, p, v in candidates
        if np.searchsorted(times, k + 150) - np.searchsorted(times, k - 150) >= 3
    ]


def retain_voices(rows, route, pulse):
    """Keep each attack and both outer voices. Reconcile repeated inner notes."""
    from playing_position import placements

    result = list(route)
    for i, (low, high) in enumerate(route):
        if not low or not high or len(low) + len(high) < 3:
            continue
        t, keys, info = rows[i]
        # Only change an inner pitch when the same voice plays it both before
        # and after the chord and the stereo evidence remains consistent.
        proposed = set(high)
        for p in keys[1:-1]:
            votes = []
            for direction in (-1, 1):
                for j in range(
                    i + direction, len(rows) if direction > 0 else -1, direction
                ):
                    u, other, source = rows[j]
                    if abs(u - t) > pulse:
                        break
                    if p in other:
                        if abs(info[p][1] - source[p][1]) < 0.25:
                            votes.append(p in route[j][1])
                        break
            if len(votes) == 2 and votes[0] == votes[1]:
                if votes[0]:
                    proposed.add(p)
                else:
                    proposed.discard(p)
        if proposed == set(high) or not proposed or len(proposed) == len(keys):
            continue
        choice = ([p for p in keys if p not in proposed], sorted(proposed))
        if max(choice[0]) >= min(choice[1]):
            continue
        if all(
            placements(tuple(part), (min(40, part[0]), 45, 50, 55, 59, 64), 0)
            for part in choice
        ):
            result[i] = choice
    return result


def balance_chords(parts):
    """Keep both outer voices when a simultaneous grip needs redistribution.

    Only reconsider existing two-player attacks. Never start an extra voice
    just to fit one isolated detection. Do not change the register or tuning.
    """
    from playing_position import placements

    if not all(parts):
        return parts
    tuning = [(min(40, min(n[2] for n in part)), 45, 50, 55, 59, 64) for part in parts]
    groups = [
        {t: list(g) for t, g in itertools.groupby(sorted(part), key=lambda n: n[0])}
        for part in parts
    ]

    def possible(notes, role):
        pitches = tuple(n[2] for n in notes)
        return len(set(pitches)) == len(pitches) and placements(
            pitches, tuning[role], 0
        )

    for t in groups[0].keys() & groups[1].keys():
        a, b = (g[t] for g in groups)
        if possible(a, 0) and possible(b, 1):
            continue
        ordered = sorted(a + b, key=lambda n: n[2])
        if len({n[2] for n in ordered}) != len(ordered):
            continue
        # Preserve the bass and top melody. Prefer a contiguous split, then
        # move as few notes as possible away from the measured stereo voice.
        candidates = []
        for k in range(max(1, len(ordered) - 6), min(len(ordered), 7)):
            left, right = ordered[:k], ordered[k:]
            if possible(left, 0) and possible(right, 1):
                moved = sum(n not in a for n in left) + sum(n not in b for n in right)
                candidates.append((moved, abs(len(left) - len(a)), k))
        if candidates:
            k = min(candidates)[2]
            groups[0][t], groups[1][t] = ordered[:k], ordered[k:]
    return [sorted(itertools.chain.from_iterable(g.values())) for g in groups]


def merge_voices(rows, route, extra, tuning):
    """Reconsider a simultaneous voicing before discarding an independent attack."""
    from playing_position import placements

    times = np.array([t for t, _, _ in rows])
    result = [(list(a), list(b)) for a, b in route]
    occupied = set()
    voices = []
    for start, end, p, v in sorted(extra, key=lambda note: -note[3]):
        i = int(np.searchsorted(times, start))
        close = [
            j for j in (i - 1, i) if 0 <= j < len(rows) and abs(times[j] - start) < 0.07
        ]
        if not close:
            voices.append((start, end, p, v))
            continue
        j = min(close, key=lambda j: abs(times[j] - start))
        low, high = result[j]
        if j in occupied or p in low or p in high:
            continue
        if high:
            # Return the lower chord tones to the accompanying hand only
            # if its entire new shape fits; preserve the detected pitches.
            chord = sorted(low + high)
            if p > chord[-1] and placements(tuple(chord), tuning, 0):
                result[j] = (chord, [])
            elif not placements(tuple(sorted([*high, p])), tuning, 0):
                continue
        occupied.add(j)
        voices.append((float(times[j]), end, p, v))
    return result, sorted(voices)


def spatial_pair(rows, *, require_order=True):
    """Find two persistent pan positions, rejecting diffuse stereo and mono."""
    if len(rows) < 8:
        return None
    pans = np.array([info[p][1] for _, keys, info in rows for p in keys])
    lo, hi = np.percentile(pans, [15, 85])
    for _ in range(5):
        if hi - lo < 0.24:
            return None
        ids = pans > (lo + hi) * 0.5
        if min(ids.mean(), 1 - ids.mean()) < 0.12:
            return None
        lo, hi = np.median(pans[~ids]), np.median(pans[ids])
    width = min(0.14, (hi - lo) * 0.23)
    if (
        min(np.mean(abs(pans[~ids] - lo) < width), np.mean(abs(pans[ids] - hi) < width))
        < 0.60
    ):
        return None
    # Independent sources must coexist, not just move from one side to the other.
    count = [0, 0]
    together = 0
    for _, keys, info in rows:
        parts = [sum(abs(info[p][1] - c) < width for p in keys) for c in (lo, hi)]
        together += int(all(parts))
        for j, n in enumerate(parts):
            count[j] += max(n - 1, 0)
    if together < max(3, 0.025 * len(rows)) or (require_order and count[0] == count[1]):
        return None
    return (lo, hi) if count[0] > count[1] else (hi, lo)


def chord_voices(rows, route, pulse):
    """Allow melody to cross a repeated grip, retaining every observed note."""
    from collections import Counter

    from playing_position import placements

    def playable(keys):
        return placements(tuple(keys), (min(40, keys[0]), 45, 50, 55, 59, 64), 0)

    if not any(low and high for low, high in route):
        return route
    result = list(route)
    pitches = [set(keys) for _, keys, _ in rows]
    for i, (t, keys, _) in enumerate(rows):
        # Read only the original route. A transfer must never provide
        # evidence for the next one. Bound work in dense passages.
        near = [
            j
            for j in range(max(0, i - 24), min(len(rows), i + 25))
            if j != i and abs(rows[j][0] - t) <= 4 * pulse
        ]
        moving = {tuple(route[j][1]) for j in near if route[j][0] and route[j][1]}
        if len(moving) < 2:
            continue
        chords = [pitches[j] for j in near if len(pitches[j]) >= 2]
        if sum(len(k) >= 3 for k in chords) < 2:
            continue
        leads = [
            (route[j][1] or rows[j][1])[-1]
            for j in near
            if (len(pitches[j]) == 1 or route[j][1])
            and abs(rows[j][0] - t) <= 2 * pulse
        ]
        notes = pitches[i]
        if len(keys) == 1:
            p = keys[0]
            if sum(abs(p - q) <= 5 for q in leads) >= 2 and not any(
                p in k for k in chords
            ):
                result[i] = ([], keys)
            continue
        similar = [k for k in chords if len(notes & k) >= len(keys) - 1]
        if not similar:
            continue
        # Repeated, playable voicings tend to stay together. Keep a
        # moving top voice if its only repetition might be a coincidence.
        repeats = sum(notes <= k for k in similar)
        if repeats:
            # A chord may recur below a re-picked lead. Only fold an
            # isolated upper note back into the accompaniment.
            if any(route[j][1] and abs(rows[j][0] - t) <= pulse for j in near):
                continue
            high = route[i][1]
            if (
                high
                and (
                    len(high) > 1
                    or repeats >= 2
                    or not any(abs(keys[-1] - q) <= 5 for q in leads)
                )
                and playable(keys)
            ):
                result[i] = (keys, [])
            continue
        if len(keys) < 3:
            continue
        # Each neighbouring grip explains all but one tone. The remaining
        # tone must follow the local melody, even when it lies below it.
        votes = Counter(next(iter(notes - k)) for k in similar)
        p, n = votes.most_common(1)[0]
        if 2 * n <= len(similar) or not any(abs(p - q) <= 5 for q in leads):
            continue
        accompaniment = [q for q in keys if q != p]
        if playable(accompaniment):
            result[i] = (accompaniment, [p])
    return preserve_register(rows, route, result, pulse)


def preserve_register(rows, route, result, pulse):
    """Reject new octave jumps between adjacent attacks of the same hand."""
    if result is route:
        return route
    kept = list(result)
    # Restoring one assignment may expose a different neighbour.
    # Each pass either returns or restores at least one changed event.
    while True:
        reject = set()
        for role in (0, 1):
            last = None
            for i, parts in enumerate(kept):
                if not parts[role]:
                    continue
                if last is not None and rows[i][0] - rows[last][0] <= pulse:
                    gap = abs(parts[role][-1] - kept[last][role][-1])
                    a, b = route[last][role], route[i][role]
                    if gap >= 12 and (not a or not b or abs(a[-1] - b[-1]) < gap):
                        reject.update(j for j in (i, last) if kept[j] != route[j])
                last = i
        if not reject:
            return kept
        for i in reject:
            kept[i] = route[i]


def follow_pan(rows, route, *, reference=None):
    from playing_position import placements

    # Estimate the players' positions from clear transients. Additional
    # re-plucks can be dominated by the other player's sustained pitch.
    pair = spatial_pair(rows if reference is None else reference)
    if pair is None:
        return route
    result = []
    for (_, keys, info), old in zip(rows, route, strict=True):
        parts = ([], [])
        for p in keys:
            a, b = (abs(info[p][1] - c) for c in pair)
            slot = (
                int(b < a)
                if abs(a - b) > 0.2 * abs(pair[1] - pair[0])
                else int(p in old[1])
            )
            parts[slot].append(p)
        if all(
            not k or placements(tuple(k), (min(40, k[0]), 45, 50, 55, 59, 64), 0)
            for k in parts
        ):
            result.append(parts)
        else:
            result.append(old)
    return result


def single_hand(rows, route, pulse, frame=None):
    """Keep an isolated, playable gesture with its phrase.

    Preserve simultaneous voices when they recur, move independently,
    or cannot be played as one grip.
    """
    from playing_position import placements

    if not rows or not any(b for _, b in route):
        return route
    tuning = (min(40, min(keys[0] for _, keys, _ in rows)), 45, 50, 55, 59, 64)
    simultaneous = [j for j, (a, b) in enumerate(route) if a and b]
    # An isolated octave, bass pickup or partial chord is insufficient
    # evidence to split an otherwise continuous single-player line.
    # Sparse double stops do not imply two musicians. Preserve interleaved
    # lines when several attacks on each part coincide across the phrase.
    if len(simultaneous) >= 3 and len(simultaneous) > 0.08 * len(rows):
        return route
    # Attacks need not coincide. A moving note can enter while a chord
    # sustains on the other guitar. Count only tones stable across the attack.
    if frame is not None:
        # Two unrelated ringing shapes are common in solo fingerpicking.
        # Require movement above the same sustained chord within a phrase.
        overlaps = []
        for (t, _, _), (low, high) in zip(rows, route, strict=True):
            if low or not high:
                continue
            k = round(t * 100)
            if k < 4 or k + 5 > len(frame):
                continue
            held = np.flatnonzero(frame[k - 4 : k + 5].min(axis=0) > 0.42) + 21
            ringing = set(held).difference(high)
            if len(ringing) < 3 or max(ringing) >= min(high):
                continue
            for u, notes, chord in reversed(overlaps):
                if t - u > 2 * pulse:
                    break
                if notes != high and len(chord & ringing) >= 3:
                    return route
            overlaps.append((t, high, ringing))
    support = []
    for i in simultaneous:
        t, _keys, info = rows[i]
        a, b = route[i]
        if (
            abs(np.median([info[p][1] for p in a]) - np.median([info[p][1] for p in b]))
            > 0.35
        ):
            support.append(t)
            continue
        for j in range(max(0, i - 5), min(len(rows), i + 6)):
            if abs(rows[j][0] - t) > 2 * pulse:
                continue
            low, high = route[j]
            if low and high and (low[0] == a[0]) != (high[-1] == b[-1]):
                support.append(t)
                break
    if any(t - s <= 4 * pulse for s, t in itertools.pairwise(support)):
        return route
    # A single impossible grip justifies a local split, not assigning
    # unrelated notes to another player throughout the whole recording.
    required = {j for j in simultaneous if not placements(tuple(rows[j][1]), tuning, 0)}
    return [
        route[i] if i in required else (keys, []) for i, (_, keys, _) in enumerate(rows)
    ]
