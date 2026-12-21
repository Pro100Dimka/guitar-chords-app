"""Localise new guitar lines against recurrent accompaniment in a single recording."""

import numpy as np
from scipy import fft
from scipy.ndimage import maximum_filter1d, uniform_filter1d

RATE = 16000
HOP = 640
SIZE = 2048


def residual(stereo):
    # Match neighbourhoods by low-register harmony, not by song position or bar.
    frames = np.lib.stride_tricks.sliding_window_view(
        np.pad(stereo, ((SIZE // 2, SIZE // 2), (0, 0))), SIZE, axis=0
    )[::HOP]
    win = np.hanning(SIZE).astype("f")
    z = fft.rfft(frames * win, axis=-1)
    mid = (z[:, 0] + z[:, 1]) * 0.5
    side = (z[:, 0] - z[:, 1]) * 0.5
    energy = np.hypot(abs(mid), abs(side))
    band = energy[:, 9:49] ** 0.65
    env = uniform_filter1d(band, 3, axis=0)
    norm = env / (1e-8 + np.linalg.norm(env, axis=1, keepdims=True))
    pad = np.pad(norm, ((4, 4), (0, 0)))
    features = np.concatenate((pad[:-8], 2 * norm, pad[8:]), axis=1) / np.sqrt(6)
    # One nearest frame per disjoint time block prevents a single sustained
    # note from voting for itself. Use the median as a soft background.
    span = 32
    bank = np.pad(features, ((0, -len(features) % span), (0, 0)))
    out = np.zeros_like(energy)
    match = np.zeros(len(features))
    if len(bank) < span * 8:
        return mid, energy, out, match
    level = np.linalg.norm(env, axis=1)
    background = maximum_filter1d(energy, 3, axis=1)
    for start in range(0, len(features), 96):
        query = features[start : start + 96]
        score = (query @ bank.T).reshape(len(query), -1, span)
        i = np.arange(len(query))
        block = (start + i) // span
        for offset in (-1, 0, 1):
            score[i, np.clip(block + offset, 0, score.shape[1] - 1)] = -1
        best = score.max(2)
        ids = np.argpartition(-best, 4, axis=1)[:, :5]
        closest = ids * span + score.argmax(2)[i[:, None], ids]
        closest = np.minimum(closest, len(features) - 1)
        match[start : start + len(i)] = np.median(best[i[:, None], ids], axis=1)

        scale = np.clip(level[start + i, None] / (level[closest] + 1e-8), 0.45, 2.2)
        reference = np.median(background[closest] * scale[:, :, None], axis=1)
        local = energy[start + i]
        out[start + i] = np.maximum(0, local - reference)
    return mid, energy, out, match


def contour(energy, extra, match):
    """Estimate F0 from co-moving partials even with a suppressed fundamental."""
    from scipy.ndimage import median_filter

    keys = np.arange(48, 85, 0.25)
    f = 440 * 2 ** ((keys - 69) / 12)
    partial = np.arange(1, 10)
    bins = np.rint(f[:, None] * partial * SIZE / RATE).astype(int)
    # A loud isolated partial is not evidence for a lower pitch unless
    # several other members of its harmonic series are present as well.
    r = extra**2 / (energy + 1e-8)
    band = np.maximum(0, r - 0.5 * (np.roll(r, 3, axis=1) + np.roll(r, -3, axis=1)))
    peaks = maximum_filter1d(band, 3, axis=1)
    scale = energy[:, 10:].max(1)
    typical = median_filter(scale, 51)
    floor = 0.035 * np.maximum(scale, typical) + 1e-7
    result = []
    for start in range(0, len(r), 128):
        v = peaks[start : start + 128, bins.clip(max=peaks.shape[1] - 1)]
        v[:, bins >= peaks.shape[1]] = 0
        norm = v / floor[start : start + len(v), None, None]
        support = norm > 1
        aligned = np.sqrt(np.minimum(norm, 18)) * np.maximum(0, 1 - 1 / (norm + 0.001))
        core = aligned.sum(2) - aligned.max(2)
        score = core + 0.25 * aligned.max(2) + 0.4 * aligned[:, :, 0]
        coherent = (
            (support.sum(2) >= 3)
            & np.any(support[:, :, ::2], 2)
            & np.any(support[:, :, 1::2], 2)
        )
        score *= coherent
        best = score.argmax(1)
        result.extend(zip(keys[best], score.max(1), strict=True))
    pitch, quality = np.array(result).T
    quality[(match < 0.75) | (scale < 0.05 * np.percentile(scale, 75))] = 0
    return pitch, quality


def runs(stereo, spectra=None):
    _, energy, extra, match = spectra if spectra is not None else residual(stereo)
    pitch, quality = contour(energy, extra, match)
    threshold = max(3.0, np.percentile(quality, 75))
    points = np.flatnonzero(quality > threshold)
    groups = []
    for j in points:
        if (
            not groups
            or j - groups[-1][-1] > 2
            or abs(pitch[j] - pitch[groups[-1][-1]]) > 1.25
        ):
            groups.append([])
        groups[-1].append(j)
    for group in groups:
        if len(group) < 2:
            continue
        a, b = group[0], group[-1] + 1
        p = int(np.rint(np.median(pitch[group])))
        # A resonant filter may suppress the fundamental. Track a new
        # family of overtones only when it stands out from the backing.
        harmonics = np.array([harmonic_level(extra[k], pitch[k]) for k in group])
        texture = harmonics.mean(0)
        resonant = (
            texture[2:].max() > 2 * max(texture[:2])
            and np.sum(texture[2:] > texture.max() * 0.13) >= 3
        )
        yield (
            float(a / 25),
            float(b / 25),
            p,
            float(np.mean(quality[group])),
            float(np.mean(match[group])),
            resonant,
        )


def harmonic_level(mag, pitch):
    """Sum narrow neighbourhoods so small tuning deviations do not split a note."""
    centers = np.rint(
        440 * 2 ** ((pitch - 69) / 12) * np.arange(1, 9) * SIZE / RATE
    ).astype(int)
    centers = centers[centers < mag.shape[-1] - 2]
    return np.max(mag[..., centers[:, None] + np.arange(-1, 2)], axis=-1)


def lead_events(stereo, layers, axis, width, main, occupied, secondary, spectra=None):
    from metrical_score import attack_beats
    from playable_preview import Attack

    if stereo is None or not main or len(stereo) < RATE * 12:
        return [], []
    # Only add audible new attacks that do not already have an owner.
    busy = np.array([g.time for g, _, _ in occupied])
    starts = np.asarray([n[0] for n in main])
    ends = np.asarray([n[1] for n in main])
    choices = []
    confirmed = []
    signatures = []
    for t, end, pitch, quality, match, resonant in runs(stereo, spectra):
        if t < axis[0] or t >= axis[-1]:
            continue
        bar = int(attack_beats(np.interp(t, axis, np.arange(len(axis))), axis) // width)
        if bar >= len(secondary) or secondary[bar] == "strum":
            continue

        sounding = np.flatnonzero((starts <= t + 0.085) & (ends > t - 0.035))
        active = {main[j][2] for j in sounding}
        if not active:
            continue
        if quality >= 5 and pitch > max(active):
            confirmed.append((t, end, pitch))
        if not resonant and (
            pitch <= min(active) + 3 or any(abs(pitch - p) <= 1 for p in active)
        ):
            continue
        harmonic = any(pitch - p in (12, 19, 24) for p in active)
        # Verify that several partials actually start together in the guitar
        # audio. A drop in the reference alone cannot create an onset.
        start = round(t * RATE)
        if start < SIZE or start + SIZE > len(stereo):
            continue
        mag = abs(
            fft.rfft(
                stereo[start - SIZE : start + SIZE].reshape(2, SIZE, 2)
                * np.hanning(SIZE)[None, :, None],
                axis=1,
            )
        )
        before, after = harmonic_level(np.linalg.norm(mag, axis=2), pitch)
        rising = np.count_nonzero(
            (after > before * 1.45) & (after > 0.08 * after.max())
        )
        if rising < 2:
            continue
        if harmonic and not resonant and (rising < 4 or pitch <= max(active)):
            continue
        if resonant and match > 0.9:
            signatures.append((t, pitch))
        if any(
            abs(main[j][2] - pitch) == 1 and starts[j] < t + 0.08 and ends[j] > t + 0.12
            for j in sounding
        ):
            continue
        simultaneous = {main[j][2] for j in np.flatnonzero(abs(starts - t) < 0.115)}
        if pitch in simultaneous:
            continue
        # A low note already supplied by a rhythm grip can be masking a
        # concurrent high melody. Never replace a distinct existing pitch.
        nearby = np.flatnonzero(abs(busy - t) < 0.095)
        owner = None
        if len(nearby):
            if len(nearby) != 1 or len(simultaneous) < 3:
                continue
            owner = occupied[nearby[0]][0]
            if (
                len(owner.notes) != 1
                or owner.notes[0][2] not in simultaneous
                or pitch <= max(simultaneous)
            ):
                continue
        choices.append(
            (float(t), float(end), pitch, bar, quality, match, resonant, owner)
        )
    rows = []
    for j, (t, end, pitch, bar, q, sim, resonant, owner) in enumerate(choices):
        near = [
            a
            for a in choices[max(0, j - 6) : j + 7]
            if abs(t - a[0]) < 2.8 and abs(pitch - a[2]) <= 9
        ]
        linked = any(
            abs(g.time - t) < 1.1 and any(abs(n[2] - pitch) <= 7 for n in g.notes)
            for g, _, _ in occupied
        )
        recurrent = (
            resonant
            and sum(abs(t - a) < 5 and abs(pitch - p) <= 5 for a, p in signatures) >= 3
        )
        if (
            rows
            and rows[-1][0].notes[0][2] == pitch
            and t - rows[-1][0].notes[0][1] < 0.08
        ):
            continue
        if (
            not linked
            and not recurrent
            and (len(near) < 3 or len({a[2] for a in near}) < 2)
        ):
            continue
        if not linked and sim < 0.9:
            continue
        if end - t < 0.11 and (
            q < 5 or not any(v[1] - v[0] >= 0.15 and abs(v[0] - t) < 1.5 for v in near)
        ):
            continue
        if owner is not None:
            if len(near) < 2 or q < 4:
                continue
            owner.notes = [
                (owner.time, max(owner.time + 0.08, end), pitch, owner.notes[0][3])
            ]
            continue
        candidates = []
        for src, o in enumerate(layers):
            if not len(o["time"]):
                continue
            clip = o["waveform"][round(t * RATE) : round(t * RATE) + SIZE]
            if len(clip) < SIZE:
                continue
            spec = abs(fft.rfft(clip * np.hanning(SIZE)))
            values = harmonic_level(spec, pitch)
            candidates.append((np.linalg.norm(values), src))
        if not candidates:
            continue
        level, src = max(candidates)
        if not level:
            continue
        idx = int(np.argmin(abs(layers[src]["time"] - t)))
        evidence = np.zeros(88)
        evidence[pitch - 21] = min(1, q / 10)
        note = (t, end, pitch, min(0.85, 0.25 + q / 25))
        rows.append((Attack(t, evidence, evidence, evidence, [note]), src, idx))

    # Do not open a staff for isolated spectral coincidences.
    kept = [
        r
        for r in rows
        if any(
            0.09 < abs(r[0].time - g.time) < 2.8
            and any(abs(n[2] - r[0].notes[0][2]) <= 9 for n in g.notes)
            for g, _, _ in rows + occupied
        )
    ]

    for g, _, _ in kept:
        bar = int(
            attack_beats(np.interp(g.time, axis, np.arange(len(axis))), axis) // width
        )
        secondary[bar] = "pick"
    return kept, confirmed


def suppress_doubled_bass(rows, main, confirmed):
    """Protect an ongoing lead from short octave jumps to the rhythm grip."""
    if len(rows) < 3 or not confirmed:
        return
    rows.sort(key=lambda row: row[0].time)
    keep = []
    for j, row in enumerate(rows):
        g = row[0]
        if j == 0 or j == len(rows) - 1 or len(g.notes) != 1:
            keep.append(row)
            continue
        prev, nxt = rows[j - 1][0], rows[j + 1][0]
        key = g.notes[0][2]
        left, right = prev.notes[0][2], nxt.notes[0][2]
        if (
            nxt.time - prev.time > 0.75
            or min(left, right) - key < 10
            or abs(left - right) > 5
        ):
            keep.append(row)
            continue
        grip = {n[2] for n in main if abs(n[0] - g.time) < 0.115}
        if len(grip) < 3 or key not in grip:
            keep.append(row)
            continue
        held = [b for a, b, p in confirmed if a - 0.04 <= g.time < b and p == left]
        if not held:
            keep.append(row)
            continue
        n = prev.notes[0]
        prev.notes[0] = (n[0], max(n[1], min(nxt.time, max(held))), *n[2:])
    rows[:] = keep
