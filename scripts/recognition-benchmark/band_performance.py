"""Performance checks for guitar and drum transcription."""

from itertools import groupby

import numpy as np
from drum_score import durations


def refine_strokes(hits, grid):
    """Tighten notation only when every instrument on a stroke benefits."""
    if not hits:
        return hits
    unit = grid["pulseTicks"]
    bars = grid["bars"]
    beats = np.r_[
        np.concatenate([b["beats"][:-1] for b in bars]), bars[-1]["beats"][-1]
    ]
    axis = np.arange(len(beats)) * unit
    groups = [
        (tick, list(group)) for tick, group in groupby(hits, key=lambda h: h["tick"])
    ]
    triplets = {tick // unit for tick, _ in groups if tick % (unit // 8)}
    boundaries = np.array([b["tick"] for b in bars])
    previous = -unit
    for i, (tick, group) in enumerate(groups):
        starts = [h["start"] for h in group]
        written = float(np.interp(tick, axis, beats))
        following = groups[i + 1][0] if i + 1 < len(groups) else axis[-1]
        if max(abs(t - written) for t in starts) > 0.05:
            raw = float(np.interp(np.median(starts), beats, axis))
            step = unit // (6 if int(raw // unit) in triplets else 8)
            target = round(raw / step) * step
            # Keep bar membership, roll order and simultaneous voices intact.
            if (
                previous + step <= target <= following - step
                and boundaries.searchsorted(target, "right")
                == boundaries.searchsorted(tick, "right")
            ):
                moved = float(np.interp(target, axis, beats))
                if all(abs(t - moved) + 0.012 < abs(t - written) for t in starts):
                    for h in group:
                        h["tick"] = target
                    tick = target
        previous = tick
    return durations(hits, unit, int(axis[-1]))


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


def unique_hats(hits, grid, top):
    """Keep real rolls, simultaneous drum voices and the closest notation."""
    hats = sorted((h for h in hits if h["lane"] == 3), key=lambda h: h["start"])
    if len(hats) < 2:
        return hits
    bars = grid["bars"]
    beats = [t for bar in bars for t in bar["beats"][:-1]] + [bars[-1]["beats"][-1]]
    unit = grid["pulseTicks"]
    ticks = np.arange(len(beats)) * unit
    written = np.interp([h["tick"] for h in hats], ticks, beats)
    rejected = set()
    first = 0
    for i in range(1, len(hats) + 1):
        if i < len(hats) and hats[i]["start"] - hats[first]["start"] <= 0.025:
            # Two distinct peaks with a valley may be a real double stroke.
            a = max(0, round(hats[i - 1]["start"] * 200))
            b = min(len(top) - 1, round(hats[i]["start"] * 200))
            if b - a < 2 or top[a + 1 : b].min() >= 0.6 * min(top[a], top[b]):
                continue
        if i - first > 1:
            best = min(
                range(first, i),
                key=lambda j: (
                    abs(written[j] - hats[j]["start"]),
                    -hats[j]["velocity"],
                ),
            )
            rejected.update(id(hats[j]) for j in range(first, i) if j != best)
        first = i
    if not rejected:
        return hits
    return durations(
        [h for h in hits if id(h) not in rejected],
        unit,
        bars[-1]["tick"] + bars[-1]["ticks"],
    )
