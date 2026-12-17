"""Rhythm accompaniment inferred independently of the filtered melody notes."""

from itertools import pairwise

import numpy as np
from fretboard import RATE


def transient_curve(x):
    # SuperFlux-style frequency neighbourhood suppresses moving harmonics.
    if len(x) < 800:
        return np.zeros(1)
    blocks = np.lib.stride_tricks.sliding_window_view(x, 640)[::80]
    out = np.zeros(len(blocks))
    for a in range(0, len(blocks), 1024):
        lo = max(0, a - 4)
        z = np.log1p(15 * abs(np.fft.rfft(blocks[lo : a + 1024] * np.hanning(640)))[:, 4:240])
        prev = np.maximum.reduce([z[:-4, :-2], z[:-4, 1:-1], z[:-4, 2:]])
        rise = np.maximum(0, z[4:, 1:-1] - prev)
        out[lo + 4 : lo + len(z)] = np.sqrt(rise[:, :50].mean(1) * rise[:, 50:].mean(1))
    return out


def evidence(x, times, predictions):
    # Give each transient and each GTP candidate to only one grid position.
    curve = transient_curve(x)
    times = np.asarray(times)
    edges = (times[1:] + times[:-1]) / 2
    bins = [set() for _ in times]
    for t, m, *_ in predictions:
        i = np.searchsorted(edges, t)
        if abs(times[i] - t) <= 0.065:
            bins[i].add(int(m) % 12)
    strength = np.zeros(len(times))
    for i, t in enumerate(times):
        k = round(t * 200) - 3
        radius = min(
            0.055,
            (times[i + 1] - t) * 0.45 if i + 1 < len(times) else 0.055,
            (t - times[i - 1]) * 0.45 if i else 0.055,
        )
        r = round(radius * 200)
        peak = curve[max(0, k - r) : max(0, k + r + 1)].max(initial=0)
        region = curve[max(0, k - 120) : max(0, k + 121)]
        if peak > 0:
            floor, top = np.percentile(region, [50, 96])
            strength[i] = np.clip((peak - floor) / (top - floor + 1e-6), 0, 1.5)
    return strength, np.array([len(v) for v in bins])


def rhythm_mask(x, times, owners, predictions, strokes):
    flux, counts = evidence(x, times, predictions)
    confidence = np.array(
        [
            strokes[max(0, round(t * 100) - 4) : max(0, round(t * 100) + 5), :2].max(initial=0)
            for t in times
        ]
    )
    energy = np.array(
        [np.linalg.norm(x[max(0, round(t * RATE)) : max(0, round(t * RATE) + 1280)]) for t in times]
    )
    audible = energy > max(1.0e-5, 0.055 * np.percentile(energy, 90))
    raw = (
        0.5 * np.minimum(flux, 1)
        + 0.3 * np.minimum(counts / 2, 1)
        + 0.2 * np.minimum(confidence * 2, 1)
    ) * audible
    borders = np.flatnonzero(np.r_[True, np.diff(owners) != 0, True])
    keep = np.zeros(len(times), bool)
    for j, (a, b) in enumerate(pairwise(borders)):
        # A partial measure must not borrow the accents of a full measure.
        peers = [
            raw[u:v]
            for l, (u, v) in enumerate(pairwise(borders))
            if l != j and abs(l - j) <= 6 and v - u == b - a and raw[u:v].mean() > 0.18
        ]
        if len(peers) < 2:
            continue
        support = np.median(peers, axis=0)
        local = raw[a:b]
        score = 0.5 * support + 0.5 * local
        mask = (score >= 0.52) & (local > 0.29)
        mask |= (local > 0.86) & (confidence[a:b] > 0.48)
        # Do not reconstruct repeats from pitch votes on a steady sustain.
        mask &= (flux[a:b] > 0.12) | (confidence[a:b] > 0.2)
        # Compressed sustain may trigger the pitch detector in every slot.
        # For an interleaved weak subdivision demand independent transients.
        for phase in (0, 1):
            if support[phase::2].mean() < support[1 - phase :: 2].mean() * 0.86:
                weak = np.arange(phase, b - a, 2)
                mask[weak] &= (local[weak] > 0.77) | (
                    (flux[a:b][weak] > 0.88) & (support[weak] > 0.53)
                )
        keep[a:b] = mask
    return keep, counts


def drive_hits(x, times, owners, active, predictions, strokes):
    """Opt-in accompaniment. Leave sparse or monophonic measures intact."""
    if not len(times):
        return [], np.zeros_like(active)
    keep, counts = rhythm_mask(x, times, owners, predictions, strokes)
    owners = np.asarray(owners)
    density = np.bincount(owners[keep], minlength=len(active))
    chords = np.bincount(owners[keep & (counts >= 2)], minlength=len(active))
    eligible = active & (density >= 4) & (chords >= 0.5 * density)
    return np.flatnonzero(keep & eligible[owners]).tolist(), eligible


def repeated_fifths(times, predictions):
    """Short low-register dyads repeated across adjacent attacks."""
    edges = (np.asarray(times[1:]) + times[:-1]) / 2
    votes = [set() for t in times]
    tight = [set() for t in times]
    for at, m, *_ in predictions:
        i = np.searchsorted(edges, at)
        if abs(at - times[i]) < 0.07:
            votes[i].add(int(m))
        if abs(at - times[i]) < 0.03:
            tight[i].add(int(m))
    roots = []
    for row in votes:
        low = min(row, default=100)
        roots.append(
            low
            if low <= 52 and low + 7 in row and not {low + 3, low + 4, low + 15, low + 16} & row
            else None
        )
    repeats = {}
    for i, r in enumerate(roots):
        if r is None:
            continue
        if roots[max(0, i - 3) : i + 4].count(r) >= 3:
            repeats[i] = (r, {r, r + 7} <= tight[i])
    return repeats


def sounding_strings(x, t, shape, tuning, capo, predictions, weak):
    """Select a struck portion of the grip instead of filling all strings."""
    ids = np.flatnonzero(np.array(shape) >= 0)
    midi = np.array([tuning[i] + capo + shape[i] for i in ids])
    freq = 440 * 2 ** ((midi - 69) / 12)
    k = round(t * RATE)
    size = 1600

    def levels(start):
        block = x[max(0, start) : max(0, start + size)]
        if len(block) < size // 2:
            return np.zeros(len(ids))
        mag = abs(np.fft.rfft(block * np.hanning(len(block)), 8192))
        return np.interp(freq * 8192 / RATE, np.arange(len(mag)), mag)

    after = levels(k)
    before = levels(k - size)
    fresh = np.maximum(0, after - before)
    votes = {int(m) for at, m, *_ in predictions if abs(at - t) < 0.055}
    strong = after > 0.16 * after.max()
    rise = (fresh > 0.22 * fresh.max()) & (fresh > 0.25 * after)
    marked = strong & (rise | np.isin(midi, list(votes)))
    if weak:
        marked &= ((midi - midi[0]) % 12 == 0) | ((midi - midi[0]) % 12 == 7) | rise
    selected = ids[marked]
    if len(selected) == 0:
        selected = ids[[int(np.argmax(after))]]
    return tuple(f if i in selected else -1 for i, f in enumerate(shape))
