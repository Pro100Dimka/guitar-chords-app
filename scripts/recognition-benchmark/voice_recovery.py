"""Trace independent pitched attacks without importing a previous transcription."""

import itertools
from dataclasses import dataclass

import numpy as np
from playable_preview import Attack
from scipy.ndimage import maximum_filter1d


@dataclass
class Peak:
    time: float
    src: int
    bar: int
    key: int
    onset: np.ndarray
    post: np.ndarray
    fresh: np.ndarray
    power: bool


def candidates(layer, src, axis, width):
    from metrical_score import attack_beats

    if "continuous" not in layer or not len(layer["time"]):
        return []
    d = layer["continuous"]
    f = layer["frame"]
    # Peak per pitch, not per mixture. A sustained loud chord should
    # not hide the quieter start of a note on another string.
    i, j = np.where((d == maximum_filter1d(d, 9, axis=0)) & (d >= 0.21))
    valid = (j >= 15) & (j < 68) & (i >= 7) & (i + 12 < len(f)) & (i / 100 >= axis[0])
    i, j = i[valid], j[valid]
    post = np.mean([f[i + k, j] for k in range(2, 10)], axis=0)
    pre = np.mean([f[i - k, j] for k in range(2, 7)], axis=0)
    live = (post > 0.50) & (post - pre > 0.24)
    peaks = []
    pulse = np.interp(i[live] / 100, axis, np.arange(len(axis)))
    for k, key, bar in zip(
        i[live], j[live], attack_beats(pulse, axis) // width, strict=True
    ):
        a = d[k - 3 : k + 4].max(0)
        v = f[k + 2 : k + 10].mean(0)
        rise = v - f[k - 7 : k - 2].mean(0)
        power = (
            key + 21 < 56
            and a[key] >= 0.28
            and a[key + 7] > 0.22
            and v[key + 7] > 0.52
            and rise[key + 7] > 0.19
            and not np.any((v[key + 3 : key + 5] > 0.55) & (a[key + 3 : key + 5] > 0.2))
            and not np.any((v[15:key] > 0.58) & (a[15:key] > 0.7 * a[key]))
        )
        if not power and (a[key] < 0.27 or v[key] < 0.62):
            continue
        peaks.append(
            Peak(float(k / 100), src, int(bar), int(key), a, v, rise, bool(power))
        )
    return peaks


def as_attack(peak, layer, keys):
    from note_comparison import releases

    score = peak.onset * peak.post
    j = int(np.argmin(abs(layer["time"] - peak.time)))
    notes = releases(
        [(peak.time, int(k + 21), float(layer["velocity"][j, k])) for k in keys],
        layer["frame"],
        layer["offset"],
    )
    if not notes:
        return None
    return Attack(peak.time, score, peak.onset, peak.post, notes), peak.src, j


def power_runs(peaks):
    """Require multiple real fifth attacks and a moving bass, not a single overtone."""
    rows = [p for p in peaks if p.power]
    for i, p in enumerate(rows):
        near = [q for q in rows[max(i - 6, 0) : i + 7] if abs(q.time - p.time) < 1.25]
        if len({q.key for q in near}) >= 2 and len(near) >= 3:
            yield p


def recover_fifths(parts, peaks, layers, descs, plans):
    for src, sequence in enumerate(peaks):
        for p in power_runs(sequence):
            owners = []
            for staff, role in enumerate((0, 3)):
                if plans[staff][p.bar] != "strum":
                    continue
                block = [
                    r
                    for r in parts[role]
                    if r[1] == src and descs[src]["bars"][r[2]] == p.bar
                ]
                if not block:
                    continue
                best = min(block, key=lambda r: abs(r[0].time - p.time))
                owners.append((abs(best[0].time - p.time), role, best))
            if not owners:
                continue
            dist, role, best = min(owners, key=lambda x: x[0])
            if dist > 0.65:
                continue
            # An audible third in a higher octave is still part of a full chord.
            thirds = [
                k for k in range(p.key + 3, len(p.post)) if (k - p.key) % 12 in (3, 4)
            ]
            if any(p.post[k] > 0.45 and p.onset[k] > 0.18 for k in thirds):
                continue
            keys = [p.key, p.key + 7]
            if p.post[p.key + 12] > 0.35:
                keys.append(p.key + 12)
            row = as_attack(p, layers[src], keys)
            if row is None:
                continue
            if dist < 0.068:
                g = best[0]
                g.score = np.maximum(g.score, row[0].score)
            else:
                if any(abs(g.time - p.time) < 0.085 for g, _, _ in parts[role]):
                    continue
                g = row[0]
                parts[role].append(row)
            g.fifth_root = p.key + 21
    for role in (0, 3):
        parts[role].sort(key=lambda r: r[0].time)


def between_notes(p, anchors):
    """Bridge a real onset between two nearby notes of the same voice."""
    times, keys = anchors
    j = np.searchsorted(times, p.time)
    if j == 0 or j == len(times):
        return False
    if not (
        0.09 <= p.time - times[j - 1] <= 0.65 and 0.09 <= times[j] - p.time <= 0.65
    ):
        return False
    lo, hi = keys[j - 1], keys[j]
    return (
        max(abs(p.key - lo), abs(p.key - hi)) <= 5
        and (lo != p.key or hi != p.key)
        and p.fresh[p.key] > 0.42
        and p.onset[p.key] >= 0.65 * p.onset.max()
    )


def returning_line(points):
    """Two pitches can form a recurring line. Ignore stacked and ringing peaks."""
    if len(points) < 4 or len({p.key for p in points}) != 2:
        return False
    seq = sorted(points, key=lambda p: p.time)
    if any(b.time - a.time < 0.075 for a, b in itertools.pairwise(seq)):
        return False
    changes = sum(a.key != b.key for a, b in itertools.pairwise(seq))
    return changes >= 3 and all(p.fresh[p.key] > 0.35 for p in seq)


def over_held_notes(layer, src, axis, width):
    """Look for a moving pitch over a stable group of already ringing strings."""
    from metrical_score import attack_beats

    if "continuous" not in layer or not len(layer["time"]):
        return []
    f, d = layer["frame"], layer["continuous"]
    i, j = np.where((d == maximum_filter1d(d, 13, axis=0)) & (d >= 0.23))
    valid = (i >= 16) & (i + 17 < len(f)) & (j >= 30) & (j < 66) & (i / 100 >= axis[0])
    i, j = i[valid], j[valid]
    pulse = np.interp(i / 100, axis, np.arange(len(axis)))
    out = []
    for k, key, bar in zip(i, j, attack_beats(pulse, axis) // width, strict=True):
        before = f[k - 16 : k - 6].mean(0)
        after = f[k + 5 : k + 17].mean(0)
        if after[key] < 0.65 or after[key] - before[key] < 0.38:
            continue
        held = np.flatnonzero((before > 0.72) & (after > 0.72))
        if len(held) < 3 or key < held[0] + 7:
            continue
        if any(key - h in (12, 19, 24) for h in held):
            continue
        rise = after - before
        if np.count_nonzero((rise > 0.35) & (after > 0.55)) > 2:
            continue
        a = d[k - 3 : k + 4].max(0)
        out.append(Peak(k / 100, src, int(bar), int(key), a, after, rise, False))
    return out


def fill_plucks(peaks, layers, rows, occupied, plan):
    """Keep interleaved attacks on the same instrument within a picked phrase."""
    if len(rows) < 2:
        return []
    busy = np.array(sorted(g.time for g, _, _ in occupied))
    result = []
    for src, sequence in enumerate(peaks):
        local = sorted(
            (g.time, g.notes[0][2]) for g, s, _ in rows if s == src and g.notes
        )
        times = np.array([t for t, _ in local])
        for p in sequence:
            if plan[p.bar] != "pick" or p.power or p.key + 21 < 40:
                continue
            j = np.searchsorted(times, p.time)
            if not j or j == len(times) or times[j] - times[j - 1] > 0.8:
                continue
            if np.min(abs(busy - p.time)) < 0.11:
                continue
            k = p.key
            if p.onset[k] < max(0.36, 0.85 * p.onset.max()) or p.fresh[k] < 0.5:
                continue
            if not any(
                abs(t - p.time) < 1.8 and pitch == k + 21
                for t, pitch in local[max(j - 10, 0) : j + 10]
            ):
                continue
            if not fundamental_present(layers[src], p):
                continue
            row = as_attack(p, layers[src], [k])
            if row:
                result.append(row)
                busy = np.append(busy, p.time)
    return result


def fundamental_present(layer, p):
    start = round(p.time * 16000)
    clip = layer["waveform"][start : start + 2560]
    spec = abs(np.fft.rfft(clip * np.hanning(len(clip)), 4096))
    center = round(440 * 2 ** ((p.key + 21 - 69) / 12) * 4096 / 16000)
    peak = spec[center - 2 : center + 3].max()
    return peak > max(0.1 * spec.max(), spec[center - 4], spec[center + 4])


def sustained_line(layers, axis, width, main, occupied, secondary):
    busy = [g.time for g, _, _ in occupied]
    result = []
    for src, layer in enumerate(layers):
        points = over_held_notes(layer, src, axis, width)
        for p in points:
            if secondary[p.bar] == "strum" or any(abs(t - p.time) < 0.10 for t in busy):
                continue
            near = [
                q
                for q in points
                if 0.1 < abs(q.time - p.time) < 1.7 and 0 < abs(q.key - p.key) <= 7
            ]
            if len(near) < 2:
                continue
            sounding = {n[2] for n in main if n[0] - 0.065 <= p.time < n[1] + 0.04}
            if len(sounding) < 3 or p.key + 21 in sounding:
                continue
            if not fundamental_present(layer, p):
                continue
            row = as_attack(p, layer, [p.key])
            if row:
                result.append(row)
                busy.append(p.time)
                secondary[p.bar] = "pick"
    return result


def moving_line(peaks, layers, main, occupied, secondary):
    """Follow a separate contour through gaps between strums, also in unison rhythm."""
    if not main:
        return []
    starts = np.array([n[0] for n in main])
    ends = np.array([n[1] for n in main])
    busy = [g.time for g, _, _ in occupied]
    options = []
    for src, sequence in enumerate(peaks):
        points = sorted(
            (g.time, g.notes[0][2] - 21)
            for g, source, _ in occupied
            if source == src and len(g.notes) == 1
        )
        anchors = np.array([t for t, _ in points]), [k for _, k in points]
        series = []
        for p in sequence:
            k = p.key
            if p.power or secondary[p.bar] == "strum" or p.onset[k] < 0.3:
                continue
            active = np.flatnonzero(
                (starts <= p.time + 0.065) & (ends > p.time - 0.045)
            )
            pitches = {main[i][2] for i in active}
            # A single arpeggio can ring across several strings without a
            # second player. Require a grip or an independently active voice.
            grip = any(
                np.count_nonzero(starts[active] == starts[i]) >= 3 for i in active
            )
            if not grip and not any(abs(t - p.time) < 0.85 for t in busy):
                continue
            bridge = between_notes(p, anchors)
            if not pitches and not bridge:
                continue
            if pitches and (k + 21 in pitches or k + 21 < min(pitches) + 5):
                continue
            if any(
                k + 21 - n in (12, 19, 24) and p.fresh[n - 21] > 0.65 * p.fresh[k]
                for n in pitches
            ):
                continue
            # Confirm the fundamental itself, independently of its upper partials.
            x = layers[src]["waveform"]
            clip = x[round(p.time * 16000) : round((p.time + 0.12) * 16000)]
            if len(clip) < 1024:
                continue
            mag = np.abs(np.fft.rfft(clip * np.hanning(len(clip)), 4096))
            center = round(440 * 2 ** ((k + 21 - 69) / 12) * 4096 / 16000)
            strength = mag[center - 2 : center + 3].max()
            if strength < 0.14 * mag[16:740].max() or strength < 1.1 * max(
                mag[center - 5], mag[center + 5]
            ):
                continue
            if bridge:
                options.append(p)
            if pitches:
                series.append(p)
        for i, p in enumerate(series):
            near = [
                q
                for q in series[max(0, i - 7) : i + 8]
                if 0.075 < abs(p.time - q.time) < 1.25 and abs(p.key - q.key) <= 8
            ]
            if len(near) >= 2 and (
                len({q.key for q in near} | {p.key}) >= 3 or returning_line([p, *near])
            ):
                options.append(p)
    result = []
    for p in sorted(options, key=lambda q: -q.onset[q.key] * q.post[q.key]):
        if any(abs(t - p.time) < 0.09 for t in busy):
            continue
        row = as_attack(p, layers[p.src], [p.key])
        if row is None:
            continue
        result.append(row)
        busy.append(p.time)
        secondary[p.bar] = "pick"
    return result


def melodic_path(rows, layers, accompaniment):
    """Trace a voice through competing pitch peaks with a soft continuity cost."""
    from note_comparison import releases

    if not rows or any("waveform" not in layers[src] for _, src, _ in rows):
        return
    prev = np.empty(0, dtype=int)
    states = []
    back = []
    choices = []
    times = np.asarray([n[0] for n in accompaniment])
    for i, (g, src, _) in enumerate(rows):
        o = layers[src]
        k = round(g.time * 100)
        near = {
            accompaniment[j][2] for j in np.flatnonzero(abs(times - g.time) < 0.065)
        }
        possible = {n[2]: n for n in g.notes}
        if "continuous" in o and len(g.notes) > 0:
            a = o["continuous"][max(0, k - 4) : k + 6].max(0)
            voice = o["frame"][k : k + 10].mean(0)
            for key in np.argsort(-a)[:4]:
                pitch = int(key + 21)
                if (
                    not 40 <= pitch <= 86
                    or pitch in possible
                    or a[key] < max(0.23, 0.56 * a.max())
                    or voice[key] < 0.48
                ):
                    continue
                notes = releases(
                    [(g.time, pitch, g.notes[0][3])], o["frame"], o["offset"]
                )
                if notes:
                    possible[pitch] = notes[0]
        options = list(possible.values())
        pitches = np.array([n[2] for n in options])
        clip = o["waveform"][max(0, k * 160) : k * 160 + 1920]
        mag = np.abs(np.fft.rfft(clip * np.hanning(len(clip)), 4096))
        fundamental = 440 * 2 ** ((pitches - 69) / 12)
        salience = np.zeros(len(pitches))
        for h in (1, 2, 3, 4):
            centers = np.rint(fundamental * h * 4096 / 16000).astype(int)
            for z, center in enumerate(centers):
                if center + 6 >= len(mag):
                    continue
                amp = max(mag[center - 2 : center + 3])
                surround = 0.5 * (mag[center - 5] + mag[center + 5])
                salience[z] += max(0, amp - surround) / h
        quality = g.score[pitches - 21] / max(
            0.15, float(g.score.max())
        ) + 0.43 * salience / (salience.max() + 1e-9)
        quality += 0.17 * g.post[pitches - 21]
        quality -= np.array(
            [
                0.42 * (p in near) + 0.18 * any(p - r in (12, 19, 24) for r in near)
                for p in pitches
            ]
        )
        # Preserve a dominant, newly struck pitch across real register jumps.
        top = int(g.score.argmax())
        if g.score[top] >= 0.35 and g.post[top] >= 0.55 and top + 21 not in near:
            quality += 0.65 * (pitches == top + 21)
        if i:
            dt = g.time - rows[i - 1][0].time
            jump = np.abs(pitches[:, None] - prev[None, :])
            penalty = np.minimum(
                0.6, 0.02 * jump + 0.025 * np.maximum(0, jump - 5)
            ) * max(0, 1 - dt / 0.85)
            matrix = states[-1][None, :] - penalty
            back.append(matrix.argmax(1))
            quality += matrix.max(1)
        prev = pitches
        states.append(quality)
        choices.append(options)
    best = states[-1].argmax()
    for i in range(len(rows) - 1, -1, -1):
        group = rows[i][0]
        chosen = choices[i][best]
        if not group.pair or chosen not in group.notes:
            group.notes = [chosen]
        if i:
            best = back[i - 1][best]
