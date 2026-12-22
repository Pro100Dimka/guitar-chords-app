"""Check whether a picked string still sounds before assigning frets."""

import numpy as np
from phrase_residual import HOP, RATE, SIZE, harmonic_level


def supported_end(spectrum, frames, start, end, limit, pitch):
    """Follow partials from an existing attack up to the next attack.

    The pitch detector often closes a note as the fundamental fades.
    A later, detached spectral peak must never bridge a real rest.
    """
    step = HOP / RATE
    if limit - end < step or end - start < step:
        return end
    a = max(0, round(start / step))
    b = min(len(spectrum), round(limit / step))
    j = max(1, round(end / step) - a)
    if b - a <= j:
        return end
    block = spectrum[a:b]
    h = harmonic_level(block, pitch)
    if h.shape[1] < 2:
        return end
    ref = h[: min(j, 5)].max(0)
    if not ref.max():
        return end
    # Require an actual spectral peak near the fundamental and reject
    # unrelated harmonics that rise after a gap.
    fundamental = round(440 * 2 ** ((pitch - 69) / 12) * SIZE / RATE)
    surround = np.maximum(block[:, fundamental - 3], block[:, fundamental + 3])
    floor = block[:, 9:].max(1)
    salient = (h[:, 0] > surround * 1.25) & (h[:, 0] > 0.09 * floor)
    common = (h > 0.16 * ref) & (ref > 0.11 * ref.max()) & (h > 0.045 * floor[:, None])
    overlap = (h @ ref) / (np.linalg.norm(h, axis=1) * np.linalg.norm(ref) + 1e-12)
    evidence = (common.sum(1) >= 2) & (overlap > 0.68)
    if frames is not None:
        k = np.minimum(
            np.rint(np.arange(a, b) * 100 * step).astype(int), len(frames) - 1
        )
        f = frames[k, pitch - 21]
        # A second guitar on the same chord can keep exciting the same
        # harmonics. Require support from this layer as well as the bus.
        evidence &= f > max(0.045, 0.12 * f[:j].max())
        evidence |= salient & (f > max(0.18, 0.4 * f[:j].max()))
    supported = (
        evidence & (h.max(1) > 0.13 * ref.max()) & (salient | (common.sum(1) >= 3))
    )
    if not any(supported[max(0, j - 2) : j]):
        return end
    last = j - 1
    for i in range(j, len(block)):
        if supported[i]:
            last = i
        elif i - last >= 2:
            break
    if last < j + 1:
        return end
    return max(end, min(limit, (a + last + 1) * step))


def releases(groups, sources, layers, spectra, boundaries):
    if spectra is None:
        return
    _, energy, _, _ = spectra
    for i, g in enumerate(groups):
        if len(g.notes) != 1:
            continue
        start, end, key, v = g.notes[0]
        limit = groups[i + 1].time if i + 1 < len(groups) else len(energy) * HOP / RATE
        k = np.searchsorted(boundaries, start, side="right")
        if k < len(boundaries):
            limit = min(limit, boundaries[k])
        source = layers[sources[start]]
        frames = source.get("frame")
        attack = source.get("continuous")
        if attack is not None:
            a = round(100 * end)
            on = attack[a : round(limit * 100), key - 21]
            if len(on):
                peaks = np.flatnonzero(on > 0.3)
                if len(peaks):
                    limit = min(limit, (a + peaks[0]) / 100)
        stop = supported_end(energy, frames, start, end, limit, key)
        g.notes = [(start, stop, key, v)]
