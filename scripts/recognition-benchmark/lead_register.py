"""Resolve isolated octave errors before selecting the guitar tuning."""

import numpy as np
from lead_transients import harmonic_path
from melody_evidence import prominence


def low_partials(wave, t, pitch):
    """A weak fundamental can still have a distinct odd harmonic series."""
    start = round(t * 16000)
    clip = wave[start : start + 2560]
    if len(clip) < 2560:
        return True
    frames = np.lib.stride_tricks.sliding_window_view(clip, 1920)[::320]
    z = abs(np.fft.rfft(frames * np.hanning(1920), 8192))
    centers = np.rint(
        440 * 2 ** ((pitch - 69) / 12) * 8192 / 16000 * np.arange(3, 12, 2)
    ).astype(int)
    centers = centers[centers + 10 < z.shape[1]]
    levels = z[:, centers[:, None] + np.arange(-4, 5)].max(2)
    side = np.maximum(z[:, centers - 10], z[:, centers + 10])
    strength = np.median((levels - side) / (z.max(1)[:, None] + 1e-12), axis=0)
    return np.count_nonzero(strength > 0.1) >= 2


def resolve(rows, layers, main=(), axis=None):
    if not rows or any(
        not {"frame", "waveform", "continuous"} <= layer.keys() for layer in layers
    ):
        return
    # Compare the same amount of musical time across tempo changes.
    if axis is not None and len(axis) > 1:
        beats = np.interp([g.time for g, _, _ in rows], axis, np.arange(len(axis)))
    else:
        beats = [g.time / 0.5 for g, _, _ in rows]
    anchors = [
        (g.time, beat, g.notes[0][2])
        for (g, _, _), beat in zip(rows, beats, strict=True)
        if len(g.notes) == 1
    ]
    for (g, _, _), beat in zip(rows, beats, strict=True):
        if len(g.notes) != 1 or g.pair:
            continue
        t, end, p, v = g.notes[0]
        i = round(t * 100)
        if i < 10 or any(i + 15 >= len(layer["frame"]) for layer in layers):
            continue
        near = np.array(
            [key for a, b, key in anchors if 0.055 < abs(a - t) and abs(b - beat) < 1.5]
        )
        if not len(near):
            continue
        activity = np.stack(
            [layer["frame"][i + 3 : i + 12].mean(0) for layer in layers]
        )
        onset = np.stack(
            [layer["continuous"][i - 4 : i + 5].max(0) for layer in layers]
        )
        heard = max(activity[:, p - 21])
        if heard > 0.5:
            continue
        for key in (p + 12, p - 12):
            if not 40 <= key <= 84 or np.mean(abs(near - key)) >= np.mean(
                abs(near - p)
            ):
                continue
            if np.min(abs(near - key)) > 5:
                continue
            if any(n[2] == key and abs(n[0] - t) < 0.085 for n in main):
                continue
            votes = (activity[:, key - 21] > 0.55) & (onset[:, key - 21] > 0.2)
            if not votes.any():
                continue
            old = max(prominence(layer["waveform"], t, p)[0] for layer in layers)
            if old > 0.16:
                continue
            peak = max(
                prominence(layers[j]["waveform"], t, key)[0]
                for j in np.flatnonzero(votes)
            )
            if peak < 0.3:
                continue
            j = int(np.argmax(activity[:, key - 21] * onset[:, key - 21]))
            path = harmonic_path(layers[j]["waveform"], round(t * 16000) + 900)
            coherent = (
                path and abs(path[0] - key) < 0.4 and path[1] >= 5 and path[2] >= 4
            )
            if key > p:
                # Require agreement across layers or a resolved series of partials.
                if (votes.sum() < 2 and not coherent) or heard > 0.4:
                    continue
                if old > 0.08:
                    continue
                if any(low_partials(layer["waveform"], t, p) for layer in layers):
                    continue
                if key not in near:
                    continue
            elif not coherent:
                continue
            g.notes = [(t, end, key, v)]
            g.score = g.score.copy()
            g.score[key - 21] = max(
                float(g.score[p - 21]), float(onset[:, key - 21].max())
            )
            break
