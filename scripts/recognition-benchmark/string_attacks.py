"""Distinguish new string attacks from partials of strings still ringing."""

import numpy as np


def string_energy(layer):
    """Measure the level change at each fundamental and its first partials."""
    x = layer["waveform"]
    time = layer["time"]
    frequencies = 440 * 2 ** ((np.arange(88) + 21 - 69) / 12)
    centers = np.rint(frequencies[:, None] * np.arange(1, 5) * 4096 / 16000).astype(int)
    centers = np.minimum(centers, 2046)
    win = np.hanning(1536).astype("f")
    padded = np.pad(x, 2048)
    frames = np.lib.stride_tricks.sliding_window_view(padded, len(win))
    levels = []
    for start in range(0, len(time), 64):
        loc = np.rint(time[start : start + 64] * 16000).astype(int) + 2048
        idx = loc[:, None] + np.array([-1856, -1536, -240, 80])
        spec = abs(np.fft.rfft(frames[np.clip(idx, 0, len(frames) - 1)] * win, 4096))
        values = np.maximum.reduce([spec[:, :, centers + i] for i in [-1, 0, 1]])
        levels.append(values)
    levels = np.concatenate(levels)
    before = levels[:, :2].max(1)
    after = levels[:, 2:].max(1)
    # A new partial should have both an absolute and a relative increase.
    floor = after.max((1, 2))[:, None, None] * 0.025 + 1e-8
    increments = np.maximum(0, after - before) / (after + floor)
    growth = (increments * np.array([0.52, 0.23, 0.15, 0.10])).sum(2)
    weight = np.minimum(1, after[:, :, 0] / (floor[:, :, 0] * 4))
    return growth, weight


def articulation(layer):
    growth, weight = string_energy(layer)
    rise = np.maximum(layer["rise"], 0)
    score = layer["score"]
    strength = score * (0.14 + growth + 0.65 * rise) * (0.65 + 0.35 * weight)
    # Separate a transient on one string from the common amplitude rise of a grip.
    active = (strength >= np.maximum(0.18, 0.58 * strength.max(1, keepdims=True))) & (
        layer["onset"] > 0.13
    )
    fresh = active & ((rise > 0.27) | (growth > 0.45))
    return strength, active, fresh


def phrase_stats(idx, info):
    strength, active, fresh = (a[idx] for a in info)
    keys = strength.argmax(1)
    changes = np.diff(keys)
    moving = changes[changes != 0]
    reversals = (moving[:-1] * moving[1:] < 0).sum()
    span = np.ptp(keys)
    narrow = (active.sum(1) <= 2).mean()
    clean = (fresh.sum(1) <= 1).mean()
    return len(keys), len(set(keys)), span, reversals, narrow, clean


def picked_phrases(layer, desc):
    """Local string changes versus repeated excitation of a chord across bars."""
    info = articulation(layer)
    strength, active, _fresh = info
    t = layer["time"]
    valid = (layer["score"].max(1) >= 0.18) & (strength.max(1) > 0.1)
    picked = np.zeros(len(t), bool)
    for b in np.unique(desc["bars"]):
        block = np.flatnonzero(desc["bars"] == b)
        mid = (t[block[0]] + t[block[-1]]) / 2
        idx = np.flatnonzero(valid & (abs(t - mid) <= 3.0))
        if len(idx) < 6:
            continue
        n, distinct, span, turns, narrow, clean = phrase_stats(idx, info)
        z = strength[idx]
        z = z / np.linalg.norm(z, axis=1, keepdims=True)
        repeated = np.mean((z[:-1] * z[1:]).sum(1) > 0.68)
        # Multiple releases in the same chord can mimic pitch movement.
        # Require changing attacks, not just a changing loudest partial.
        root = layer["score"][idx].argmax(1)
        held = ((layer["rise"][idx] < 0.15) & (layer["onset"][idx] > 0.4)).sum(1)
        opposed = turns >= max(2, 0.32 * n) and distinct >= 3 and span >= 5
        plucks = (
            narrow >= 0.65 and repeated < 0.28 or narrow > 0.5 and repeated < 0.15
        ) and opposed
        ringing = (
            clean >= 0.50
            and np.mean(held >= 2) > 0.35
            and opposed
            and np.ptp(root) >= 10
            and np.median(root + 21) >= 52
        )
        # A strum can shift its accent from bass to treble while the same
        # set of strings is struck again. Compare the whole onset vectors.
        context = np.flatnonzero(valid & (abs(t - mid) <= 6.0))
        raw = layer["score"][context]
        norm = raw / np.linalg.norm(raw, axis=1, keepdims=True)
        shared = np.mean((norm[:-1] * norm[1:]).sum(1) > 0.65)
        broad = np.mean(
            (raw >= np.maximum(0.13, 0.36 * raw.max(1, keepdims=True))).sum(1) >= 3
        )
        mask = raw >= np.maximum(0.13, 0.36 * raw.max(1, keepdims=True))
        single_rise = np.mean(((layer["rise"][context] > 0.3) & mask).sum(1) <= 1)
        sweep = np.mean(
            [
                np.ptp(delay[m]) >= 2 if m.sum() >= 3 else False
                for delay, m in zip(layer["delay"][context], mask, strict=True)
            ]
        )
        low = np.mean(raw.argmax(1) + 21 < 53)
        alternating = shared < 0.38 and broad < 0.82 and low < 0.48
        # Closely synchronised pairs or triples can be fingerpicked too.
        separated = (
            opposed and repeated < 0.24 and shared < 0.50 and sweep < 0.1 and low < 0.30
        )
        # Reiterated wide grips at short intervals often keep sounding.
        # Require a stable pedal and moving upper notes above that pedal.
        pedal = mask.mean(0).max() > 0.65 and np.median(np.diff(t[context])) > 0.21
        ringing = ringing and low < 0.25 and single_rise > 0.5 and sweep < 0.1 and pedal
        if (
            pedal
            and opposed
            and low < 0.25
            and sweep < 0.1
            and repeated < 0.45
            and narrow > 0.6
        ):
            ringing = True
        separated = separated and broad < 0.88
        if (
            (plucks and alternating)
            or ringing
            or separated
            or (opposed and shared < 0.2 and broad < 0.25)
        ):
            picked[block] = True
    # Bridge uncertain bars only inside the same continuous plucked phrase.
    for b in np.unique(desc["bars"]):
        block = np.flatnonzero(desc["bars"] == b)
        before, after = block[0] - 1, block[-1] + 1
        if before < 0 or after >= len(t) or not (picked[before] and picked[after]):
            continue
        if (
            np.diff(t[before : after + 1]).max() < 1
            and np.mean(active[block].sum(1) >= 3) < 0.5
        ):
            picked[block] = True
    # A sustained bass can hide individual string onsets for several beats.
    # Join only where the attacks on either side share that same register.
    for left, right in zip(
        np.flatnonzero(picked)[:-1], np.flatnonzero(picked)[1:], strict=True
    ):
        if right == left + 1 or t[right] - t[left] > 8:
            continue
        idx = np.arange(left, right + 1)
        if np.diff(t[idx]).max() > 1 or np.median(np.diff(t[idx])) < 0.21:
            continue
        raw = layer["score"][idx]
        mask = raw >= np.maximum(0.13, 0.36 * raw.max(1, keepdims=True))
        if (
            mask.mean(0).max() > 0.6
            and np.mean(raw.argmax(1) + 21 < 53) < 0.25
            and np.ptp(strength[idx].argmax(1)) >= 7
        ):
            picked[idx] = True
    return strength, picked


def follow_sources(groups, descs, rows, sequence):
    """Assign a melodic source for a phrase, including rests in the accompaniment."""
    rhythm, line, ordinary = rows
    if len(groups) < 2 or any("articulated" not in d for d in descs):
        return
    times = [d["time"] for d in descs]
    keys = [d["energy"].argmax(1) for d in descs]
    valid = [d["energy"].max(1) > 0.20 for d in descs]
    leading = {}
    for b, mode in enumerate(sequence):
        if ">" in mode:
            continue
        local = [
            np.flatnonzero((abs(d["bars"] - b) <= 1) & v)
            for d, v in zip(descs, valid, strict=True)
        ]
        candidates = []
        for src, idx in enumerate(local):
            if len(idx) < 4 or descs[src]["articulated"][idx].mean() < 0.5:
                continue
            upper = keys[src][idx]
            if len(set(upper)) < 3:
                continue
            for base, ref in enumerate(local):
                if src == base or len(ref) < 4:
                    continue
                lower = keys[base][ref]
                if np.median(upper) < np.median(lower) + 4 and not (
                    np.median(upper) >= np.median(lower)
                    and descs[base]["strum"][ref].mean() > 0.7
                    and descs[src]["strum"][idx].mean() < 0.5
                ):
                    continue
                dt = abs(times[src][idx, None] - times[base][ref])
                close = dt.argmin(1)
                gap = dt.min(1)
                unique = (gap < 0.6) & (
                    (gap > 0.09)
                    | (
                        descs[base]["energy"][ref[close], upper]
                        < 0.35 * descs[base]["energy"][ref[close]].max(1)
                    )
                )
                if unique.sum() >= 3 and unique.mean() > 0.45:
                    candidates.append((unique.sum(), src, base))
        if candidates:
            _, src, base = max(candidates)
            leading[b] = (src, base)
    # Keep a short gap in the same voice when the neighbouring phrases agree.
    for b, mode in enumerate(sequence):
        if (
            b - 1 in leading
            and leading[b - 1] == leading.get(b + 1)
            and ">" not in mode
        ):
            leading[b] = leading[b - 1]
    if not leading:
        return
    # Reassign the accompanying source as a unit when it had been put on
    # the lead staff. Do not leave both parts on a single staff.
    for b, (src, base) in leading.items():
        backing = [r for r in line if r[1] == base and descs[base]["bars"][r[2]] == b]
        if backing and not any(
            s != src and descs[s]["bars"][j] == b for _, s, j in rhythm + ordinary
        ):
            restore = {id(g) for g, _, _ in backing}
            line[:] = [r for r in line if id(r[0]) not in restore]
            (rhythm if sequence[b] == "strum" else ordinary).extend(backing)
        for j in np.flatnonzero(descs[src]["bars"] == b):
            descs[src].setdefault("solo", set()).add(j)

    def routed(row):
        _, src, j = row
        b = descs[src]["bars"][j]
        return leading.get(b, (None, None))[0] == src

    for part in (rhythm, ordinary):
        line.extend(row for row in part if routed(row))
        part[:] = [row for row in part if not routed(row)]
    if not rhythm and not ordinary:
        # No independent accompaniment survived. Keep one playable staff.
        ordinary.extend(sorted(line, key=lambda r: r[0].time))
        line.clear()
        return
    rhythm.sort(key=lambda r: r[0].time)
    ordinary.sort(key=lambda r: r[0].time)
    existing = {(s, j) for _, s, j in line}
    for src, gs in enumerate(groups):
        for g in gs:
            j = int(np.searchsorted(times[src], g.time))
            if not routed((g, src, j)) or (src, j) in existing or not valid[src][j]:
                continue
            line.append((g, src, j))
    line.sort(key=lambda r: r[0].time)


def upper_phrases(layers, axis, width, main, occupied, secondary):
    """Follow register changes above a sounding grip, including quieter attacks."""
    from metrical_score import attack_beats
    from scipy.signal import find_peaks
    from voice_recovery import Peak, as_attack, fundamental_present

    if not main:
        return []
    starts = np.array([n[0] for n in main])
    ends = np.array([n[1] for n in main])
    busy = [g.time for g, _, _ in occupied]
    result = []
    for src, layer in enumerate(layers):
        if "continuous" not in layer or not len(layer["time"]):
            continue
        f = layer["frame"]
        a = layer["continuous"]
        points = []
        # Keep only independent pitch rises. A continuing upper tone can
        # modulate in level in time with many consecutive strums.
        for key in range(34, 68):
            for k in find_peaks(a[:, key], distance=12, height=0.22)[0]:
                t = float(k / 100)
                if t < axis[0] or k < 12 or k + 14 >= len(f):
                    continue
                post = f[k + 3 : k + 14, key].mean()
                prior = f[k - 12 : k - 4, key].mean()
                if post < 0.48 or post - prior < 0.26:
                    continue
                active = np.flatnonzero((starts < t + 0.05) & (ends > t - 0.04))
                chord = {main[j][2] for j in active}
                if len(chord) < 3 or key + 21 <= max(chord):
                    continue
                bar = int(
                    attack_beats(np.interp(t, axis, np.arange(len(axis))), axis)
                    // width
                )
                if secondary[bar] != "pick" and secondary[bar] != "rest":
                    continue
                rise = f[k + 3 : k + 14].mean(0) - f[k - 12 : k - 4].mean(0)
                if any(
                    key + 21 - p in (12, 19, 24) and rise[p - 21] > 0.6 * rise[key]
                    for p in chord
                ):
                    continue
                p = Peak(
                    t,
                    src,
                    bar,
                    key,
                    a[k - 3 : k + 4].max(0),
                    f[k + 3 : k + 14].mean(0),
                    rise,
                    False,
                )
                if fundamental_present(layer, p):
                    points.append(p)
        points.sort(key=lambda p: p.time)
        for i, p in enumerate(points):
            nearby = [
                q
                for q in points[max(0, i - 6) : i + 7]
                if 0.10 < abs(q.time - p.time) < 2 and abs(q.key - p.key) <= 7
            ]
            if len(nearby) < 2 or not any(q.key != p.key for q in nearby):
                continue
            if any(abs(t - p.time) < 0.11 for t in busy):
                continue
            row = as_attack(p, layer, [p.key])
            if row:
                result.append(row)
                busy.append(p.time)
                secondary[p.bar] = "pick"
    return result
