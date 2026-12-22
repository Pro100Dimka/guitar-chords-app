"""Check independent plucks between accompaniment attacks before fingering."""

import numpy as np
from melody_evidence import fits_grid, scan
from note_comparison import releases
from playable_preview import Attack


def restart(wave, t, pitch):
    """Require a distinct rise in multiple partials after a local valley."""
    start = round(t * 16000)
    if start < 1600 or start + 1600 > len(wave):
        return False
    frames = np.lib.stride_tricks.sliding_window_view(
        wave[start - 1600 : start + 1600], 960
    )[::320]
    mag = abs(np.fft.rfft(frames * np.hanning(960), 4096))
    centers = np.rint(
        440 * 2 ** ((pitch - 69) / 12) * np.arange(1, 7) * 4096 / 16000
    ).astype(int)
    centers = centers[centers < 2045]
    h = mag[:, centers[:, None] + np.arange(-3, 4)].max(2)
    level = h[-3:].mean(0)
    prior = h[:3].mean(0)
    rises = (level > 1.55 * prior) & (level > 0.075 * mag[-3:].max())
    return rises[0] and rises.sum() >= 2 and h[-3:, 0].min() > 0.3 * level[0]


def bus_rise(stereo, t, pitch):
    """A changing separation mask can simulate an attack on one layer.
    Check for a rising partial on the guitar bus before spatial separation.
    """
    if stereo is None:
        return True
    i = round(t * 16000)
    if i < 1600 or i + 1600 > len(stereo):
        return False
    x = stereo[i - 1600 : i + 1600].mean(axis=1)
    blocks = np.lib.stride_tricks.sliding_window_view(x, 1280)[
        [0, 320, 1600, 1760, 1920]
    ]
    mag = abs(np.fft.rfft(blocks * np.hanning(1280), 4096))
    bins = np.rint(
        440 * 2 ** ((pitch - 69) / 12) * np.arange(1, 7) * 4096 / 16000
    ).astype(int)
    bins = bins[bins < 2042]
    level = mag[:, bins[:, None] + np.arange(-2, 3)].max(2)
    side = np.maximum(mag[:, bins - 6], mag[:, bins + 6])
    rise = (
        (level[2:] > 1.4 * level[:2].mean(0))
        & (level[2:] > 1.25 * side[2:])
        & (level[2:] > 0.05 * mag[2:].max(1)[:, None])
    )
    return bool(np.any(rise.sum(0) >= 2))


def recover(rows, rhythm, main, layers, axis, width, secondary):
    if not rows or not main:
        return
    pulse = float(np.median(np.diff(axis)))
    anchors = sorted((g.time, g.notes[0][2]) for g, _, _ in rows if len(g.notes) == 1)
    occupied = [g.time for g, _, _ in rows + rhythm]
    attacks = np.unique([n[0] for n in main])
    options = []
    for src, layer in enumerate(layers):
        for tone in scan(layer, src, axis, width):
            t, p = tone.time, tone.pitch
            if not 0 <= tone.bar < len(secondary) or secondary[tone.bar] == "strum":
                continue
            if (
                tone.confidence < 0.28
                or tone.level < 0.4
                or np.min(abs(attacks - t)) < 0.085
            ):
                continue
            if any(abs(a - t) < 0.105 for a in occupied):
                continue
            left = [k for a, k in anchors if 0 < t - a < 2 * pulse]
            right = [k for a, k in anchors if 0 < a - t < 2 * pulse]
            if not left or not right:
                continue
            repeat = left[-1] == p == right[0]
            # When registers alternate, check the melodic interval and
            # require either a prior occurrence or another layer vote.
            i = round(t * 100)
            other = any(
                j != src
                and "continuous" in l
                and len(l["continuous"]) > i + 4
                and l["continuous"][i - 4 : i + 5, p - 21].max() > 0.3
                for j, l in enumerate(layers)
            )
            adjacent = min(abs(p - left[-1]), abs(p - right[0])) <= 5
            if not repeat and not (
                adjacent
                and tone.confidence > 0.38
                and (
                    p in left + right
                    or (other and max(abs(p - left[-1]), abs(p - right[0])) <= 12)
                )
            ):
                continue
            # Exclude simultaneous octave or fifth partials of a louder string.
            onset = layer["continuous"][i - 4 : i + 5].max(0)
            if any(
                onset[p - 21 - d] > 0.7 * tone.onset
                for d in (12, 19, 24)
                if p - 21 >= d
            ):
                continue
            if not restart(layer["waveform"], t, p):
                continue
            if bus_rise(layers[0].get("stereo"), t, p):
                options.append(tone)
    for tone in sorted(options, key=lambda o: -o.confidence):
        t, p, src = tone.time, tone.pitch, tone.source
        if any(abs(a - t) < 0.105 for a in occupied) or not fits_grid(
            t, occupied, axis
        ):
            continue
        layer = layers[src]
        notes = releases(
            [(t, p, 0.35 + 0.45 * tone.onset)], layer["frame"], layer["offset"]
        )
        if not notes or notes[0][1] - t < 0.075:
            continue
        end = min(notes[0][1], min(a for a in occupied if a > t))
        score = np.zeros(88)
        score[p - 21] = tone.onset
        idx = int(np.argmin(abs(layer["time"] - t)))
        rows.append(
            (Attack(t, score, score, score, [(t, end, p, notes[0][3])]), src, idx)
        )
        occupied.append(t)
        secondary[tone.bar] = "pick"
    rows.sort(key=lambda row: row[0].time)
