"""Recover short pitches from the common spacing of moving partials."""

import numpy as np
from scipy.signal import find_peaks


def harmonic_path(x, center):
    # 40 ms windows limit smearing of slides. Each candidate needs
    # multiple peaks, including at least one non-octave partial.
    offsets = center + np.arange(-4, 5) * 160
    offsets = offsets[(offsets >= 320) & (offsets + 320 < len(x))]
    if not len(offsets):
        return
    z = abs(
        np.fft.rfft(x[offsets[:, None] + np.arange(-320, 320)] * np.hanning(640), 4096)
    )
    if not z.max():
        return
    keys = np.arange(48, 85, 0.1)
    freqs = 440 * 2 ** ((keys - 69) / 12)
    h = np.arange(1, 10)
    bins = freqs[:, None] * h * 4096 / 16000
    votes = []
    for mag in z:
        if mag.max() < z.max() * 0.25:
            continue
        ids = find_peaks(mag[:1450], height=0.07 * mag.max(), distance=14)[0]
        ids = ids[ids > 30]
        if len(ids) < 2:
            continue
        j = np.searchsorted(ids, bins)
        lo = ids[np.maximum(0, j - 1)]
        hi = ids[np.minimum(len(ids) - 1, j)]
        near = np.where(abs(lo - bins) < abs(hi - bins), lo, hi)
        w = np.exp(-0.5 * ((near - bins) / (2 + 0.007 * bins)) ** 2) * np.sqrt(
            mag[near] / mag.max()
        )
        match = w > 0.22
        score = (
            (w.sum(1) - 0.65 * w.max(1) + 0.25 * w[:, 0])
            * (match[:, ::2].any(1) & match[:, 1::2].any(1))
            * (w.max(1) > 0.8)
        )
        k = score.argmax()
        if score[k] > 0.64:
            votes.append((keys[k], score[k] * mag.max(), match[k].sum()))
    if len(votes) < 3:
        return
    p, v, n = np.array(votes).T
    group = abs(p[:, None] - p) < 1.1
    best = group[(group @ v).argmax()]
    if best.sum() < 3 or v[best].sum() < v.sum() * 0.5:
        return
    return round(float(np.median(p[best])), 2), int(best.sum()), int(max(n[best]))


def brief_notes(x, ratio, existing):
    """Find isolated transients inside a pitched phrase, even during a slide."""
    env = np.std(x[: len(x) // 320 * 320].reshape(-1, 320), axis=1)
    if len(env) < 12 or not existing:
        return
    floor = np.percentile(env, 95)
    proposals = []
    for j in find_peaks(env, height=2 * floor, distance=5, prominence=floor)[0]:
        if j < 5 or j + 6 >= len(env) or ratio[j] < 0.4:
            continue
        if max(env[j - 5 : j].min(), env[j + 1 : j + 6].min()) > 0.24 * env[j]:
            continue
        a = b = int(j)
        while env[a - 1] > 0.25 * env[j]:
            a -= 1
        while env[b] > 0.25 * env[j]:
            b += 1
        if b - a < 2 or any(abs(a - i) < 5 or i <= j < k for i, k, *_ in existing):
            continue
        estimate = harmonic_path(x, 320 * j + 160)
        if estimate is None:
            continue
        pitch, count, partials = estimate
        if partials < 3:
            continue
        key = round(pitch)
        if not any(
            abs(j - i) < 75 and abs(key - p) <= 12 and r > 0.4 and q > 0.4
            for i, _, p, q, r, _ in existing
        ):
            continue
        proposals.append(
            (
                a,
                b,
                key,
                min(0.9, 0.35 + 0.05 * count),
                ratio[j],
                env[j],
                count,
                partials,
                j,
            )
        )
    for *note, count, partials, j in proposals:
        # Require local corroboration for a weak or ambiguous pitch.
        # Each transient still supplies its own pitch and duration.
        weak = (count < 4 and partials < 4) or ratio[j] < 0.45
        if (
            weak
            and not any(
                0 < abs(i - j) < 75 and abs(p - note[2]) <= 1 and c >= 4 and h >= 3
                for _, _, p, _, _, _, c, h, i in proposals
            )
            and not any(
                0 < abs(i - j) < 75
                and abs(p - note[2]) <= 1
                and q > 0.4
                and r > 0.5
                and v > floor
                for i, _, p, q, r, v in existing
            )
        ):
            continue
        yield tuple(note)
