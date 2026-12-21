"""Monophonic singing on the same playback grid as Direct guitars."""

import numpy as np
from metrical_score import playback_grid, timeline
from pulse import PPQ
from scipy.signal import resample_poly
from vocal_score import HOP, RATE, analyse_voice, quantize


def analyse(voice):
    return analyse_voice(resample_poly(voice, 160, 441), hybrid=True)


def align(analysis, ctx, duration, origin):
    active = np.flatnonzero(analysis[0])
    if len(active):
        origin = min(origin, float(active[0]) * HOP / RATE)
    axis, bars = timeline(ctx, duration, origin)
    axis, _ = playback_grid(axis, ctx.count)
    for i, bar in enumerate(bars):
        j = i * ctx.count
        bar.update(pickup=False, beats=axis[j : j + ctx.count + 1])
    grid = {"bars": bars, "pulseTicks": PPQ, "meter": [ctx.count, 4]}
    events = quantize(grid, *analysis, performance=True) if len(active) else []
    print(f"Нот вокала — {len(events)}")
    return origin, (grid, events)
