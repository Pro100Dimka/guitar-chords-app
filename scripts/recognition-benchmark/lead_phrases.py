"""Follow a rising guitar voice across the changing grips of its accompaniment."""

from collections import defaultdict

import numpy as np
from melody_evidence import fits_grid
from metrical_score import attack_beats
from playable_preview import Attack
from scipy.ndimage import maximum_filter1d


def collect_strums(parts, descs, sequence, secondary, axis, width, layers=()):
    """Consolidate interleaved chord attacks only when the two hands alternate."""
    freed = {}
    tracks = None
    blocks = defaultdict(list)
    for row in parts[3]:
        _, src, j = row
        blocks[int(descs[src]["bars"][j])].append(row)
    for bar, block in blocks.items():
        if (
            not 0 < bar < len(sequence) - 1
            or sequence[bar] != "strum"
            or secondary[bar] != "strum"
        ):
            continue
        neighbors = secondary[bar - 1], secondary[bar + 1]
        if "strum" in neighbors:
            continue
        if len(block) < 2:
            continue
        left, right = axis[bar * width], axis[(bar + 1) * width]
        primary = [g.time for g, _, _ in parts[0] if left <= g.time < right]
        if not primary:
            continue
        occupied = [g.time for g, _, _ in parts[0] + parts[2]]
        times = sorted(g.time for g, _, _ in block)
        if not (min(primary) < times[0] or max(primary) > times[-1]):
            continue
        if any(abs(t - a) < 0.085 for t in times for a in occupied):
            continue
        if any(t < times[-1] and t > times[0] for t in primary):
            continue
        if not all(
            fits_grid(t, occupied + times[:j], axis) for j, t in enumerate(times)
        ):
            continue
        if neighbors != ("pick", "pick"):
            # Before counterpoint recovery a real lead can be labelled as rests.
            # Only bridge a bounded hole with a moving voice over the chords.
            if not (min(primary) < times[0] and max(primary) > times[-1]):
                continue
            if sequence[bar - 1] != "strum" or sequence[bar + 1] != "strum":
                continue
            if tracks is None:
                tracks = [list(ridges(layer)) for layer in layers]
            pulse = (right - left) / width
            scores = {}
            for src, track in enumerate(tracks):
                peaks = [
                    (t, p, v)
                    for t, _, p, v, _ in track
                    if times[0] - 0.08 <= t < right and v > 0.65
                ]
                if any(
                    0.1 < u - t < pulse and 0 < abs(p - q) <= 7
                    for t, p, _ in peaks
                    for u, q, _ in peaks
                ):
                    scores[src] = sum(v for _, _, v in peaks)
            if not scores:
                continue
            freed[bar] = max(scores, key=scores.get)
        moved = {id(row[0]) for row in block}
        parts[0].extend(block)
        parts[0].sort(key=lambda r: r[0].time)
        parts[3][:] = [r for r in parts[3] if id(r[0]) not in moved]
        secondary[bar] = "rest"
    return freed


def ridges(layer):
    """A pitch must become prominent and remain pitched across several frames."""
    if "continuous" not in layer or not len(layer["time"]):
        return
    frame = layer["frame"]
    density = layer["continuous"]
    i, j = np.where(
        (density >= 0.23) & (density == maximum_filter1d(density, 9, axis=0))
    )
    valid = (j >= 36) & (j <= 67) & (i >= 16) & (i + 18 < len(frame))
    i, j = i[valid], j[valid]
    after = np.mean([frame[i + k, j] for k in range(3, 14)], axis=0)
    before = np.mean([frame[i - k, j] for k in range(3, 13)], axis=0)
    valid = (after > 0.62) & (after - before > 0.24)
    wave = layer["waveform"]
    window = np.hanning(1920)
    for k, key in zip(i[valid], j[valid], strict=True):
        # Three overlapping spectra prevent a single transient from passing.
        start = k * 160
        if start + 2880 > len(wave):
            continue
        blocks = np.stack(
            [
                wave[start + offset : start + offset + 1920]
                for offset in (-1920, 0, 480, 960)
            ]
        )
        mag = abs(np.fft.rfft(blocks * window, 4096))
        center = round(440 * 2 ** ((key + 21 - 69) / 12) * 4096 / 16000)
        peak = mag[:, center - 2 : center + 3].max(1)
        floor = mag[:, 15:650].max(1)
        local = np.maximum(mag[:, center - 5], mag[:, center + 5])
        good = (peak > 1.3 * local) & (peak > 0.36 * floor) & (peak > 1.8 * peak[0])
        # A quieter attack can grow into the dominant note after the
        # strum transient. Require a sustained fundamental, not one bin.
        emerging = (
            density[k, key] > 0.5
            and peak[1:].max() > 0.8 * floor[1:].max()
            and np.all(peak[1:] > 0.48 * floor[1:])
            and np.median(peak[1:]) > 1.25 * peak[0]
            and np.all(peak[1:] > local[1:])
        )
        if not emerging and good[1:].sum() < 2:
            continue
        # The upper partial of a lower string may rise with its parent.
        active = density[k - 3 : k + 4].max(0)
        if any(
            active[key - d] > 0.75 * active[key]
            and frame[k + 6, key - d] - frame[k - 6, key - d] > 0.35
            for d in (12, 19, 24)
        ):
            continue
        last = k + 12
        while last < len(frame) and frame[last, key] > 0.42:
            if density[last, key] > 0.5 and frame[last - 3, key] < 0.55:
                break
            last += 1
        # A grip can keep the pitch classifier open after the melodic
        # string has stopped. Follow the partial itself until it fades.
        if last - k > 18:
            samples = wave[start : min(len(wave), 160 * last + 960)]
            chunks = np.lib.stride_tricks.sliding_window_view(samples, 1920)[::640]
            spec = abs(np.fft.rfft(chunks * window, 4096))
            partial = spec[:, center - 2 : center + 3].max(1)
            quiet = partial < np.maximum(
                0.14 * peak[1:].max(), 0.08 * spec[:, 15:650].max(1)
            )
            drop = np.flatnonzero(quiet[2:-1] & quiet[3:])
            if len(drop):
                last = min(last, k + 4 * (int(drop[0]) + 3))
        yield (
            float(k / 100),
            float(last / 100),
            int(key + 21),
            float(np.median(peak[1:] / (1e-9 + floor[1:]))),
            float(density[k, key]),
        )


def follow(rows, rhythm, main, layers, axis, width, secondary, freed=None):
    if not rows or not main:
        return
    grips = defaultdict(set)
    for n in main:
        grips[n[0]].add(n[2])
    chords = np.array(sorted(t for t, keys in grips.items() if len(keys) >= 3))
    if not len(chords):
        return
    anchors = sorted(
        (g.time, g.notes[0][2], src) for g, src, _ in rows if len(g.notes) == 1
    )
    pulse = np.median(np.diff(axis))
    for src, layer in enumerate(layers):
        points = list(ridges(layer))
        for t, end, p, level, confidence in points:
            if not axis[0] <= t < axis[-1]:
                continue
            bar = int(
                attack_beats(np.interp(t, axis, np.arange(len(axis))), axis) // width
            )
            if not 0 <= bar < len(secondary) or secondary[bar] not in ("rest", "pick"):
                continue
            active = chords[abs(chords - t) < pulse]
            if len(active) < 2 or any(abs(t - g.time) < 0.095 for g, _, _ in rhythm):
                continue
            # A tone shared with the grip can still be a new melodic
            # attack when the same chord was already playing underneath.
            overlap = [p in grips[a] for a in active]
            bridge = freed and freed.get(bar) == src and level > 0.65
            if not bridge and any(overlap) and (sum(overlap) < 2 or level < 0.55):
                continue
            nearby = [
                (a, q)
                for a, q, s in anchors
                if s == src and 0.09 < abs(a - t) < 3 * pulse and abs(p - q) <= 8
            ]
            before = [q for a, q in nearby if a < t]
            after = [q for a, q in nearby if a > t]
            moving = any(
                0.1 < abs(t - a) < 2 * pulse and 0 < abs(q - p) <= 7
                for a, _, q, _, _ in points
            )
            if not (
                bridge
                and moving
                or before
                and after
                and len(set(before + after + [p])) >= 2
                or nearby
                and moving
                and len(nearby) >= 2
            ):
                continue
            close = [(g, s) for g, s, _ in rows if abs(g.time - t) < 0.09]
            if close:
                # A real simultaneous bass and upper attack can be
                # fingered together. Never discard the bass to add it.
                if len(close) != 1 or not before or not after or not moving:
                    continue
                g, s = close[0]
                if (
                    s != src
                    or len(g.notes) != 1
                    or abs(t - g.time) > 0.04
                    or confidence < 0.45
                ):
                    continue
                low = g.notes[0][2]
                if not (
                    7 <= p - low <= 17
                    and low < min(before[-1], after[0]) - 4
                    and level > 0.52
                ):
                    continue
                if any(p in grips[a] for a in active if abs(a - t) < 0.08):
                    continue
                g.notes = [*g.notes, (g.time, end, p, 0.3 + 0.45 * confidence)]
                g.score = g.score.copy()
                g.score[p - 21] = confidence
                g.pair = True
                continue
            if not fits_grid(t, [g.time for g, _, _ in rows + rhythm], axis):
                continue
            j = int(np.argmin(abs(layer["time"] - t)))
            score = np.zeros(88)
            score[p - 21] = confidence
            g = Attack(t, score, score, score, [(t, end, p, 0.3 + 0.45 * confidence)])
            rows.append((g, src, j))
            secondary[bar] = "pick"
    rows.sort(key=lambda r: r[0].time)
