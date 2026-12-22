"""Performance checks for guitar and drum transcription."""

import numpy as np
from performance_passes import refine_strokes, unique_hats


def backing_gain(mix, audio):
    """Limit the melody guitar to the backing's typical simultaneous level."""
    peak_gain = 0.85 * abs(mix).max() / max(abs(audio).max(), 1e-6)
    length = len(audio) // 6400 * 6400
    if not length:
        return peak_gain
    backing = mix[:length].mean(axis=1)
    g, v = (
        np.sqrt(np.mean(track.reshape(-1, 6400) ** 2, axis=1))
        for track in (backing, audio[:length])
    )
    active = (g > 0.05 * g.max()) & (v > 0.1 * v.max())
    if not active.any():
        return peak_gain
    return min(peak_gain, np.median(g[active] / v[active]))
