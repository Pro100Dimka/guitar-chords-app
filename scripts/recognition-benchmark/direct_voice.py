"""Monophonic singing on the same playback grid as Direct guitars."""

import os
import numpy as np
from phoneme_notes import Singing
from ctc_notes import transcribe
from metrical_score import playback_grid, timeline
from pulse import PPQ
from scipy.signal import resample_poly
from vocal_score import HOP, RATE, analyse_voice, boundaries, quantize, refine


def analyse(voice, song=None):
    if os.getenv("FREETUNE_DIRECT_VOICE") == "ctc-ce":
        if song is None:
            raise ValueError("CTC-CE requires the source song")
        from separate import decode

        return transcribe(voice, decode(song).mean(axis=1))
    return analyse_voice(resample_poly(voice, 160, 441), hybrid=True)


def finish_analysis(analysis):
    """Retry unavailable syllable timing once after the guitar GPU work."""
    if isinstance(analysis, Singing) or len(analysis) != 6 or analysis[4] is not None:
        return analysis
    path, levels, scores, _, _, audio = analysis
    probabilities = boundaries(audio)
    if probabilities is None:
        print("Границы слогов определены по звуку без нейросетевой модели.")
        return analysis
    print("Модель границ слогов сработала при повторной попытке.")
    path = path.copy()
    edges = refine(path, levels, scores, probabilities)
    return path, levels, scores, edges, probabilities, audio


def align(analysis, ctx, duration, origin):
    if isinstance(analysis, Singing):
        if analysis.notes:
            origin = min(origin, analysis.notes[0][0])
    else:
        active = np.flatnonzero(analysis[0])
        if len(active):
            origin = min(origin, float(active[0]) * HOP / RATE)
    axis, bars = timeline(ctx, duration, origin)
    axis, _ = playback_grid(axis, ctx.count)
    for i, bar in enumerate(bars):
        j = i * ctx.count
        bar.update(pickup=False, beats=axis[j : j + ctx.count + 1])
    grid = {"bars": bars, "pulseTicks": PPQ, "meter": [ctx.count, 4]}
    if isinstance(analysis, Singing):
        events = analysis.events(grid)
    else:
        events = quantize(grid, *analysis, performance=True) if len(active) else []
    print(f"Нот вокала — {len(events)}")
    return origin, (grid, events)
