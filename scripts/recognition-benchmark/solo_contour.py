"""Follow the dominant pitched voice in the non-repeating guitar signal."""

import itertools

import numpy as np
from phrase_residual import HOP, RATE, SIZE
from scipy.signal import istft


def foreground(mid, energy, extra):
    return istft(
        (mid * (extra / (energy + 1e-8)) ** 2).T, nperseg=SIZE, noverlap=SIZE - HOP
    )[1].astype("f")


def activations(x):
    import torch
    import torchcrepe

    device = "cuda" if torch.cuda.is_available() else "cpu"
    frames = torch.from_numpy(np.pad(x, 512)).unfold(0, 1024, 320)
    out = []
    with torch.inference_mode():
        for block in frames.split(256):
            normalized = block - block.mean(1, keepdim=True)
            normalized /= normalized.std(1, keepdim=True).clamp_min(1e-7)
            out.append(
                torchcrepe.infer(normalized.to(device), model="full", device=device)
                .cpu()
                .numpy()
            )
    return np.concatenate(out)


def track(x):
    a = activations(x)
    # CREPE frequency bins are spaced by 20 cents. Decode deterministically.
    midi = (
        69 + 12 * np.log2(10 / 440) + (1997.3794084376191 + np.arange(360) * 20) / 100
    )
    k = a.argmax(1)
    f = np.lib.stride_tricks.sliding_window_view(np.pad(x, 512), 1024)[::320]
    return midi[k], a.max(1), np.std(f, axis=1)


def segments(p, q, v, ratio, flux):
    """Segment reliable F0 islands. Allow brief dropouts within a held note."""
    from scipy.ndimage import maximum_filter1d, median_filter
    from scipy.signal import find_peaks

    p = median_filter(p, 3)
    level = np.maximum(np.percentile(v, 70) * 0.35, median_filter(v, 101) * 0.55)
    good = (v > level) & (q > 0.25) & (ratio > 0.18) & (p >= 45) & (p <= 88)
    attacks = find_peaks(flux, distance=5, height=median_filter(flux, 31) * 2.2)[0]
    restart = set(
        attacks[v[attacks] > 1.55 * maximum_filter1d(v, 3)[np.maximum(0, attacks - 4)]]
    )
    groups = []
    for j in np.flatnonzero(good):
        if groups:
            g = groups[-1]
            last = g[-1]
            if (
                j - last <= 4
                and not any(k in restart for k in range(last + 1, j + 1))
                and abs(p[j] - np.median(p[g[-4:]])) < 1.45
                and not (
                    len(g) >= 4
                    and j + 4 <= len(p)
                    and q[j : j + 4].min() > 0.6
                    and np.ptp(p[j : j + 4]) < 0.45
                    and np.ptp(p[g[-4:]]) < 0.45
                    and abs(np.median(p[j : j + 4]) - np.median(p[g[-4:]])) > 0.82
                )
            ):
                g.append(j)
                continue
        groups.append([j])
    for g in groups:
        if len(g) < 3 or max(q[g]) < 0.45:
            continue
        a, b = g[0], g[-1] + 1
        weights = v[g] * q[g]
        key = round(np.average(p[g], weights=weights))
        yield (
            a,
            b,
            key,
            float(np.average(q[g], weights=weights)),
            max(ratio[g]),
            max(v[g]),
        )


def accents(x, ratio, p, q, f0, strength):
    """Short filtered attacks can have a measurable pitch only near the peak."""
    from scipy.signal import find_peaks

    env = np.std(x[: len(x) // 320 * 320].reshape(-1, 320), axis=1)
    floor = np.percentile(env, 95)
    peaks = find_peaks(env, distance=5, height=1.6 * floor, prominence=floor)[0]
    valleys = [i + np.argmin(env[i:j]) for i, j in itertools.pairwise(peaks)]
    for pos, j in enumerate(peaks):
        left = valleys[pos - 1] if pos else 0
        right = valleys[pos] if pos < len(valleys) else len(env)
        a = b = j
        while a > left and env[a - 1] > 0.26 * env[j]:
            a -= 1
        while b < right and env[b] > 0.23 * env[j]:
            b += 1
        if b - a < 3 or max(ratio[a:b]) < 0.46:
            continue
        # Use a coherent harmonic family, otherwise require periodicity.
        region = np.arange(a // 2, min(len(f0), b // 2 + 1))
        k = region[np.argmax(strength[region])]
        h = a + np.argmax(q[a:b] * env[a:b])
        if strength[k] >= 2.5:
            key = round(f0[k])
        elif q[h] > 0.48:
            key = round(p[h])
        else:
            continue
        if 49 <= key <= 88:
            yield (
                a,
                b,
                key,
                max(q[h], min(0.95, strength[k] / 6)),
                max(ratio[a:b]),
                env[j],
            )


def correct_octaves(pitch, level, fundamental, strength):
    """Resolve octave alternatives in one pass, without crossing a quiet gap."""
    best = np.zeros(len(pitch))
    result = pitch.copy()
    for j in np.flatnonzero((strength >= 3) & (fundamental >= 48)):
        center = min(len(pitch) - 1, 2 * j)
        for i in range(max(0, center - 4), min(len(pitch), center + 6)):
            delta = pitch[i] - fundamental[j]
            octaves = round(delta / 12)
            if octaves not in (1, 2) or abs(delta - 12 * octaves) >= 1.35:
                continue
            lo, hi = sorted((i, center))
            if level[lo : hi + 1].min() < 0.24 * max(level[i], level[center]):
                continue
            score = strength[j] / (1 + 0.25 * abs(i - center))
            if score > best[i]:
                best[i] = score
                result[i] = pitch[i] - 12 * octaves
    return result


def stable_candidates(notes):
    """Reject a brief weak pitch excursion competing with a repeated note.

    Keep both measured attacks of the repeated note. A short note with
    independent support, a rest or an actual register change must survive.
    """
    for i, note in enumerate(notes):
        if 0 < i < len(notes) - 1:
            left, right = notes[i - 1], notes[i + 1]
            a, b, key, q, _, peak = note
            if (
                left[2] == right[2] != key
                and b - a <= 4
                and right[0] - a <= 5
                and a - left[1] <= 3
                and right[1] - right[0] > b - a
                and q < min(left[3], right[3])
                and peak < right[5]
            ):
                continue
        yield note


def decode(spectra):
    from phrase_residual import contour

    mid, e, z, m = spectra
    x = foreground(mid, e, z)
    if not np.any(x):
        return []
    p, q, v = track(x)
    f0, strength = contour(e, z, m)
    frames = np.minimum(np.arange(len(p)) // 2, len(e) - 1)
    ratio = (np.linalg.norm(z, axis=1) / (1e-8 + np.linalg.norm(e, axis=1)))[frames]
    # Distorted tones can shift the strongest partial by one or two
    # octaves. Require a local harmonic series before lowering a pitch.
    p = correct_octaves(p, v, f0, strength)
    flux = np.maximum(0, np.diff(v, prepend=0))
    out = []
    for a, b, key, conf, contrast, peak in segments(p, q, v, ratio, flux):
        # Keep the most stable pitch of a continuous bend or vibrato.
        if (
            out
            and a - out[-1][1] <= 3
            and abs(out[-1][2] - key) <= 1
            and not (
                out[-1][2] != key
                and b - a >= 4
                and out[-1][1] - out[-1][0] >= 4
                and conf > 0.65
                and out[-1][3] > 0.65
            )
            and np.min(v[out[-1][1] - 1 : a + 1]) > 0.38 * min(out[-1][-1], peak)
        ):
            prev = out.pop()
            key = prev[2] if prev[-1] > peak else key
            a = prev[0]
            conf = max(conf, prev[3])
            contrast = max(contrast, prev[4])
            peak = max(peak, prev[-1])
        out.append((a, b, key, conf, contrast, peak))
    for a, b, key, conf, r, peak in accents(x, ratio, p, q, f0, strength):
        if not any(abs(i - a) < 4 or (i <= a and j >= b) for i, j, *_ in out):
            out.append((a, b, key, conf, r, peak))
    from lead_transients import brief_notes

    out.extend(list(brief_notes(x, ratio, out)))
    out.sort()
    scale = np.percentile(v, 75)
    return [
        (a / 50, b / 50, key, q, r, peak / (1e-8 + scale))
        for a, b, key, q, r, peak in stable_candidates(out)
    ]


def independent_attack(extra, t, key, parents):
    """Does the upper tone rise independently of the potential parent?"""
    from phrase_residual import harmonic_level

    k = round(t * RATE / HOP)
    if k < 2 or k >= len(extra) - 1:
        return False
    region = extra[k - 2 : k + 2]
    levels = harmonic_level(region, key)
    after = levels[2:].max(0)
    before = levels[:2].mean(0)
    if (
        not after.max()
        or np.count_nonzero((after > before * 1.5) & (after > after.max() * 0.1)) < 2
    ):
        return False
    for p in parents:
        low = harmonic_level(region, p)[:, 0]
        if low[2:].max() > max(0.28 * after.max(), low[:2].mean() * 1.2):
            return False
    return True


def crossing(note, candidates, main, extra, pulse):
    """A detached reply can briefly cross below a ringing accompaniment."""
    t, end, key, q, r, peak = note
    if r < 0.5 or q < 0.5 or peak < 3 or end - t > pulse:
        return False
    if any(abs(n[0] - t) < 0.085 for n in main):
        return False
    # Require a local phrase on both sides, without bootstrapping from bass.
    neighbors = [
        a - t
        for a, _, p, c, contrast, v in candidates
        if 0.09 < abs(a - t) < 2 * pulse
        and p > key
        and p - key <= 9
        and c > 0.4
        and contrast > 0.4
        and v > 2
    ]
    if not any(d < 0 for d in neighbors) or not any(d > 0 for d in neighbors):
        return False
    return independent_attack(extra, t, key, [])


def complete(spectra, layers, axis, width, main, ordinary, rhythm, secondary):
    from metrical_score import attack_beats
    from phrase_residual import harmonic_level
    from playable_preview import Attack

    if spectra is None or not main:
        return
    candidates = decode(spectra)
    pulse = np.median(np.diff(axis))
    _, _, extra, _ = spectra
    times = np.array([n[0] for n in main])
    ends = np.array([n[1] for n in main])
    # Require a neighbouring lead line or a prominent foreground cluster.
    seeds = [(g.time, n[2]) for g, _, _ in ordinary for n in g.notes]
    anchors = []
    possible = []
    for t, end, key, q, r, peak in candidates:
        if not axis[0] <= t < axis[-1]:
            continue
        bar = int(attack_beats(np.interp(t, axis, np.arange(len(axis))), axis) // width)
        if not 0 <= bar < len(secondary) or secondary[bar] == "strum":
            continue
        active = [
            main[i][2] for i in np.flatnonzero((times <= t + 0.08) & (ends > t - 0.045))
        ]
        parents = [p for p in active if key - p in (12, 19, 24)]
        if (
            parents
            and r < 0.6
            and not (
                peak > 3 and r > 0.4 and independent_attack(extra, t, key, parents)
            )
        ):
            continue
        if key in active:
            continue
        if (
            active
            and key < min(active)
            and key < 55
            and not crossing((t, end, key, q, r, peak), candidates, main, extra, pulse)
        ):
            continue
        if key < 49 or peak < 0.55 or r < 0.24:
            continue
        if r > 0.55 and peak > 2 and q > 0.48 and end - t >= 0.075:
            anchors.append((t, key))
        possible.append((t, end, key, q, r, peak, bar))

    # Follow brief, similarly coloured replies after gaps. Compare timbre
    # with the current recording's measured attacks, never copy a note.
    def colour(t, end):
        a = round(25 * t)
        clip = extra[a : max(a + 1, round(25 * end))]
        if not len(clip):
            return np.zeros(24)
        power = np.mean(clip**2, axis=0)
        bands = np.sqrt(np.add.reduceat(power, np.geomspace(6, 800, 24).astype(int)))
        return bands / (np.linalg.norm(bands) + 1e-8)

    horizon = width * np.median(np.diff(axis)) * 4
    voices = [
        (t, key, colour(t, end))
        for t, end, key, q, r, peak, bar in possible
        if peak > 4
        and r > 0.46
        and any(abs(a - t) < 2 and abs(key - p) <= 12 for a, p in seeds)
    ]
    # Include simultaneous attacks already assigned to the accompaniment
    # as timbre observations only. Their pitches must never be doubled.
    for a, b, p, q, r, v in candidates:
        if (
            v > 4
            and r > 0.46
            and q > 0.4
            and any(abs(t - a) < horizon and abs(p - key) <= 12 for t, key, _ in voices)
            and not any(t == a for t, _, _ in voices)
        ) and any(n[2] == p and abs(n[0] - a) < 0.09 for n in main):
            voices.append((a, p, colour(a, b)))
    for t, end, key, q, r, peak, bar in possible:
        support = [p for a, p in seeds if abs(t - a) < 2 and abs(p - key) <= 12]
        strong = [p for a, p in anchors if abs(t - a) < 2 and abs(p - key) <= 9]
        linked = (
            len(support) >= 2
            and min(abs(p - key) for p in support) <= 7
            and (r >= 0.4 or q >= 0.7)
        )
        reliable = len(strong) >= 3 or (len(strong) >= 2 and support) or linked
        # Separated, prominent foreground notes sometimes answer after
        # a rest. Use the initial phrase as a timbre reference and also
        # require a neighbouring attack with similar spectral contrast.
        if not reliable and peak > 3 and r > 0.4 and q > 0.35:
            shape = colour(t, end)
            matches = [
                shape @ other
                for a, p, other in voices
                if abs(t - a) < 2 * horizon and abs(key - p) <= 12
            ]
            reply = any(
                0.1 < abs(t - a) < horizon / 2
                and abs(key - p) <= 12
                and v > 3
                and contrast > 0.4
                for a, _, p, _, contrast, v, _ in possible
            )
            reliable = (
                peak > 4
                and r > 0.46
                and (bool(support) or max(matches, default=0) > 0.8)
                or sum(s > 0.72 for s in matches) >= 2
                or (reply and len(matches) >= 2 and max(matches) > 0.56)
            )
        if not reliable:
            continue
        if end - t < 0.095 and (r < 0.4 or peak < 1):
            continue
        near = [
            g
            for g, _, _ in ordinary
            if abs(g.time - t) < 0.085
            or (g.time < t and any(n[1] > t and n[2] == key for n in g.notes))
        ]
        if near:
            for g in near:
                if len(g.notes) == 1 and g.notes[0][2] == key:
                    n = g.notes[0]
                    g.notes = [(n[0], max(n[1], end), *n[2:])]
            continue
        if any(abs(g.time - t) < 0.09 for g, _, _ in rhythm):
            continue
        sources = []
        for i, l in enumerate(layers):
            if not len(l["time"]):
                continue
            clip = l["waveform"][round(t * RATE) : round(t * RATE) + SIZE]
            spec = abs(np.fft.rfft(clip * np.hanning(len(clip)), SIZE))
            sources.append((np.linalg.norm(harmonic_level(spec, key)), i))
        if not sources:
            continue
        level, i = max(sources)
        if not level:
            continue
        idx = int(np.argmin(abs(layers[i]["time"] - t)))
        score = np.zeros(88)
        score[key - 21] = q
        ordinary.append(
            (
                Attack(
                    t, score, score, score, [(t, end, key, min(0.85, 0.3 + 0.55 * q))]
                ),
                i,
                idx,
            )
        )
        if peak > 3 and r > 0.4 and q > 0.4 and not any(a == t for a, _, _ in voices):
            voices.append((t, key, colour(t, end)))
        secondary[bar] = "pick"
    ordinary.sort(key=lambda row: row[0].time)
    return candidates


def reassign(spectra, layers, axis, width, main, rows, rhythm, secondary):
    """Move isolated attacks from the backing only with independent timbre evidence."""
    from collections import Counter

    from metrical_score import attack_beats
    from playable_preview import Attack

    if spectra is None or len(rows) < 2 or len(main) < 3:
        return
    _, energy, extra, _ = spectra
    power = np.linalg.norm(extra, axis=1)
    ratio = power / (1e-8 + np.linalg.norm(energy, axis=1))
    cutoff = np.percentile(power, 95)
    # Use only strong onsets within the same local passage as timbre references.
    bands = np.sqrt(
        np.add.reduceat(extra**2, np.geomspace(6, 800, 24).astype(int), axis=1)
    )
    bands /= np.linalg.norm(bands, axis=1, keepdims=True) + 1e-8

    def peak(t):
        a = max(0, round(25 * t) - 1)
        return a + np.argmax(power[a : a + 4]) if a < len(power) else len(power) - 1

    voices = []
    for g, _, _ in rows:
        k = peak(g.time)
        if ratio[k] > 0.5 and power[k] > cutoff and len(g.notes) == 1:
            voices.append((g.time, g.notes[0][2], bands[k]))
    if len(voices) < 2:
        return
    horizon = 4 * width * np.median(np.diff(axis))
    counts = Counter(n[0] for n in main)
    moved = set()
    for n in main[1:]:
        t, end, key, amp = n[:4]
        if (
            counts[t] != 1
            or key < 49
            or any(abs(t - g.time) < 0.095 for g, _, _ in rows + rhythm)
        ):
            continue
        bar = int(attack_beats(np.interp(t, axis, np.arange(len(axis))), axis) // width)
        if not 0 <= bar < len(secondary) or secondary[bar] not in ("pick", "rest"):
            continue
        k = peak(t)
        if power[k] < cutoff or ratio[k] < 0.45:
            continue
        matches = [
            shape @ bands[k]
            for a, p, shape in voices
            if abs(t - a) < horizon and abs(key - p) <= 12
        ]
        if sum(v > 0.78 for v in matches) < 2:
            continue
        src = min(
            (abs(times[j] - t), i, j)
            for i, o in enumerate(layers)
            if len(times := o["time"])
            for j in [np.argmin(abs(times - t))]
        )
        score = np.zeros(88)
        score[key - 21] = max(matches)
        rows.append(
            (Attack(t, score, score, score, [(t, end, key, amp)]), src[1], src[2])
        )
        moved.add(t)
        secondary[bar] = "pick"
    main[:] = [n for n in main if n[0] not in moved]
    rows.sort(key=lambda row: row[0].time)


def bridge_chords(
    candidates, spectra, layers, axis, width, main, rows, rhythm, secondary
):
    """Check ambiguous upper harmonics against independent string attacks."""
    from lead_transients import harmonic_path
    from melody_evidence import fits_grid
    from metrical_score import attack_beats
    from playable_preview import Attack

    if not candidates or not rows:
        return
    pulse = np.median(np.diff(axis))
    anchors = [(g.time, g.notes[0][2]) for g, _, _ in rows if len(g.notes) == 1]
    occupied = [g.time for g, _, _ in rows + rhythm]
    signal = None
    for t, end, key, q, r, peak in candidates:
        if (
            not axis[0] <= t < axis[-1]
            or q < 0.5
            or r < 0.4
            or peak < 1.5
            or end - t < 0.075
        ):
            continue
        if any(abs(a - t) < 0.1 for a in occupied):
            continue
        near = [
            a - t for a, p in anchors if abs(a - t) < 2 * pulse and abs(key - p) <= 8
        ]
        if not near or min(near) >= 0 or max(near) <= 0:
            continue
        chord = {n[2] for n in main if abs(n[0] - t) < 0.085}
        if len(chord) < 3 or key <= max(chord):
            continue
        bar = int(attack_beats(np.interp(t, axis, np.arange(len(axis))), axis) // width)
        if not 0 <= bar < len(secondary) or secondary[bar] not in ("pick", "rest"):
            continue
        i = round(t * 100)
        sources = []
        for src, layer in enumerate(layers):
            if (
                "continuous" not in layer
                or not len(layer["time"])
                or i < 6
                or i + 10 >= len(layer["frame"])
            ):
                continue
            onset = layer["continuous"][i - 5 : i + 6, key - 21].max()
            level = layer["frame"][i + 3 : i + 10, key - 21].mean()
            if onset > 0.3 and level > 0.35:
                sources.append((onset * level, src))
        if not sources or not independent_attack(spectra[2], t, key, []):
            continue
        if signal is None:
            signal = foreground(*spectra[:3])
        evidence = harmonic_path(signal, round(t * RATE) + 640)
        if (
            not evidence
            or abs(evidence[0] - key) > 0.45
            or evidence[1] < 5
            or evidence[2] < 4
        ):
            continue
        if not fits_grid(t, occupied, axis):
            continue
        _, src = max(sources)
        # A short foreground peak may end while the string still rings.
        # Stop on loss of pitch or at the next known attack.
        frame = layers[src]["frame"][:, key - 21]
        limit = min([t + pulse, *(a for a in occupied if a > t)])
        stop = round(end * 100)
        if np.all(frame[i + 3 : stop] > 0.45):
            while stop < min(len(frame), round(limit * 100)) and frame[stop] > 0.45:
                stop += 1
            end = max(end, stop / 100)
        idx = int(np.argmin(abs(layers[src]["time"] - t)))
        score = np.zeros(88)
        score[key - 21] = q
        rows.append(
            (Attack(t, score, score, score, [(t, end, key, 0.3 + 0.5 * q)]), src, idx)
        )
        occupied.append(t)
        secondary[bar] = "pick"
    rows.sort(key=lambda row: row[0].time)
