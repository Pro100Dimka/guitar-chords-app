"""Audio evidence for each attack. Low-confidence gestures stay in the review file."""

import csv
from itertools import groupby
from xml.etree import ElementTree as ET

import numpy as np
from chord_performance import fresh_groups
from scipy.signal import find_peaks

RATE = 16000


def palm_mutes(audio, rate, attacks):
    """Look for recurring dark, decaying strokes, independent of stem gain."""
    times = np.asarray(attacks)
    audio = np.asarray(audio).reshape(len(audio), -1)
    features = np.zeros((len(times), 2))
    valid = np.zeros(len(times), bool)
    for i, (start, end) in enumerate(zip(times, np.r_[times[1:], len(audio) / rate])):
        x = audio[round(rate * start) : round(rate * min(end, start + 0.22))]
        if len(x) < 0.075 * rate or not np.any(x):
            continue
        length = len(x) // 3
        power = np.abs(np.fft.rfft(x * np.hanning(len(x))[:, None], axis=0)) ** 2
        freq = np.fft.rfftfreq(len(x), 1 / rate)
        low = power[(freq >= 65) & (freq < 300)].sum()
        high = power[(freq >= 650) & (freq < 5000)].sum()
        early, late = np.mean(x[:length] ** 2), np.mean(x[-length:] ** 2)
        if min(low, high, early) > 0:
            features[i] = 10 * np.log10([low / high, early / max(late, early * 1e-8)])
            valid[i] = True
    result = np.zeros(len(times), bool)
    if not valid.any():
        return result
    dark, decay = features.T
    floor = np.clip(np.percentile(dark[valid], 25) + 5, -4, 2)
    for i, t in enumerate(times):
        near = valid & (np.abs(times - t) <= 0.55)
        if valid[i] and near.sum() >= 3:
            result[i] = (
                np.median(dark[near]) > floor
                and np.median(decay[near]) > 1
                and dark[i] > floor - 4
                and decay[i] > -1
            )
    # A clipped final attack cannot supply its own decay measurement.
    if (
        len(times) >= 3
        and len(audio) / rate - times[-1] < 0.075
        and result[-3:-1].all()
        and times[-1] - times[-2] < 0.55
        and np.any(audio[round(times[-1] * rate) :])
    ):
        result[-1] = True
    return result


def contour(x, pitch):
    if len(x) < 1850:
        return np.array([])
    frames = np.lib.stride_tricks.sliding_window_view(x[:RATE], 1280)[::240]
    spec = np.abs(np.fft.rfft(frames * np.hanning(1280), 4096))
    freq = 440 * 2 ** ((pitch - 69) / 12)
    mid = freq * 4096 / RATE
    lo, hi = round(mid * 0.81), round(mid * 1.21)
    k = spec[:, lo:hi].argmax(1) + lo
    ids = np.arange(len(k))
    a, b, c = [spec[ids, k + i] for i in (-1, 0, 1)]
    if np.median(b / (spec[:, 16:].max(1) + 1e-8)) < 0.48:
        return np.array([])
    delta = np.clip(0.5 * (a - c) / (a - 2 * b + c - 1e-12), -0.5, 0.5)
    return 12 * np.log2((k + delta) / mid)


def analyse(setup, notes, layers, *, performance=None, filtered=None):
    groups = [(t, list(rows)) for t, rows in groupby(sorted(notes), key=lambda n: n[0])]
    sources = setup["sources"]
    pm = set()
    for src in set(sources.values()):
        times = [t for t, _ in groups if sources[t] == src]
        x = layers[src].get("waveform")
        if x is not None and len(times) >= 3:
            pm.update(
                t for t, m in zip(times, palm_mutes(x, RATE, times), strict=True) if m
            )
    result = []
    damped = {}
    for i, (t, rows) in enumerate(groups):
        src = sources[t]
        layer = layers[src]
        x = layer.get("waveform")
        mark = []
        maybe = []
        result.append((t, src, mark, maybe))
        if x is None:
            continue
        end = max(n[1] for n in rows)
        nxt = groups[i + 1] if i + 1 < len(groups) else None
        gap = nxt[0] - t if nxt else len(x) / RATE - t
        displaced = (
            len(rows) == 1
            and layer.get("lead_waveform") is not None
            and (t, rows[0][2]) in layer["lead_attacks"]
        )
        if displaced:
            # Use the source that actually carries the confirmed melody.
            # The accompaniment may have a different articulation at this time.
            x = layer["lead_waveform"]
            gap = min(gap, end - t)
            pm.discard(t)
        clip = x[round(t * RATE) : round(min(t + 0.95, t + gap) * RATE)]
        if len(clip) < 800:
            continue
        n = min(len(clip), int(0.20 * RATE))
        q = n // 3
        early, late = [float(np.mean(z * z)) for z in (clip[:q], clip[n - q : n])]
        decay = late / (early + 1e-10)
        mag = np.abs(np.fft.rfft(clip[:n] * np.hanning(n), 4096))[16:1500]
        flat = np.exp(np.mean(np.log(mag + 1e-10))) / (mag.mean() + 1e-10)
        j = int(np.argmin(abs(layer["time"] - t)))
        measured = abs(t - layer["time"][j]) < 0.055
        pitches = [r[2] for r in rows]
        confidence = (
            layer["score"][j, np.asarray(pitches) - 21].max() if measured else 1.0
        )
        if performance is not None:
            from expression_preview import string_decay

            # Estimate note-specific attack levels from the observed partials.
            bins = np.rint(
                440 * 2 ** ((np.array(pitches) - 69) / 12) * 4096 / RATE
            ).astype(int)
            partials = bins[:, None] * np.arange(1, 4)
            indices = np.clip(
                partials[:, :, None] + np.arange(-2, 3) - 16, 0, len(mag) - 1
            )
            weight = np.linalg.norm(mag[indices].max(-1), axis=1)
            # Measure strength against the entire spectrum, even for a
            # solo note that coincides with a loud chord in the other part.
            reference = max(weight.max(), mag.max(), 1e-10)
            for p, w in zip(pitches, weight, strict=True):
                performance[t, p] = {
                    "marks": mark,
                    "strength": float(w / reference),
                    "displaced": displaced,
                }
            if t in pm:
                ratio = string_decay(clip[:n], pitches)
                if ratio is None or end > t + max(0.26, gap + 0.06):
                    pm.remove(t)
                else:
                    damped[t] = ratio
        if flat > 0.38 and decay < 0.12 and end - t < 0.13 and confidence < 0.32:
            mark.append("Dead")
        elif t in pm and decay < 0.72 and min(n[2] for n in rows) < 58:
            mark.append("PM")
        elif end - t > 0.42 and decay > 0.54 and end > t + gap + 0.07:
            mark.append("Let ring")
        elif end - t < min(0.13, 0.46 * gap) and decay < 0.35:
            mark.append("Staccato")
        if (
            measured
            and not displaced
            and layer["accent"][j]
            > 1.45 * np.median(layer["accent"][max(0, j - 6) : j + 7])
        ):
            mark.append("Accent")
        if len(rows) > 1 and not measured:
            continue
        if len(rows) > 1:
            pitches = sorted(
                n[2] - 21 for n in rows if layer["score"][j, n[2] - 21] > 0.15
            )
            delays = layer["delay"][j, pitches]
            if len(delays) >= 3 and np.ptp(delays) >= 2:
                if np.all(np.diff(delays) >= 0):
                    maybe.append("Downstroke")
                if np.all(np.diff(delays) <= 0):
                    maybe.append("Upstroke")
            continue
        pitch, _, string, fret = rows[0][2:]
        if filtered and (t, pitch) in filtered:
            curve = filtered[t, pitch][: max(0, round((end - t - 0.04) / 0.015))]
            if performance is not None and len(curve) >= 2:
                performance[t, pitch].update(filtered=True, curve=curve)
            # Write a rising semitone only if sustained at the destination.
            # Smaller inflections and releases stay in the audio contour.
            if (
                fret > 0
                and len(curve) >= 10
                and abs(curve[0]) < 0.3
                and 0.75 <= np.median(curve[-3:]) <= 1.25
                and np.min(np.diff(curve)) >= -0.15
                and np.max(np.diff(curve)) < 0.45
                and not {"Dead", "PM", "Staccato"}.intersection(mark)
            ):
                mark.append("Bend")
            continue
        if "Dead" in mark:
            continue
        if pitch >= 52 and flat < 0.12 and end - t > 0.22:
            hz = 440 * 2 ** ((pitch - 69) / 12)
            spectrum = np.abs(np.fft.rfft(clip[:n] * np.hanning(n), 8192))

            def strength(r, hz=hz, spectrum=spectrum):
                k = round(hz * r * 8192 / RATE)
                return spectrum[max(0, k - 6) : k + 7].max(initial=0)

            if strength(1) > 0.72 * spectrum.max() and strength(2) + strength(
                3
            ) < 0.24 * strength(1):
                maybe.append("Harmonic")
        path = contour(clip, pitch)
        if displaced and len(path) >= 5:
            from scipy.ndimage import median_filter

            path = median_filter(path, 3)
            if (
                performance is not None
                and np.max(abs(np.diff(path))) < 0.75
                and abs(np.median(path)) < 0.5
            ):
                performance[t, pitch]["curve"] = path
        if len(path) < 5 or np.percentile(abs(np.diff(path)), 90) > 0.52:
            continue
        if len(path) > 18 and 0.25 < np.ptp(path) < 1.45:
            peaks = find_peaks(path, prominence=0.2, distance=5)[0]
            if len(peaks) >= 3 and np.all(
                (np.diff(peaks) >= 6) & (np.diff(peaks) <= 17)
            ):
                mark.append("Vibrato")
        if (
            len(path) > 10
            and abs(path[0]) < 0.45
            and np.median(path[-4:]) > 0.8
            and np.mean(np.diff(path) > -0.08) > 0.78
        ):
            maybe.append("Bend")
        if (
            nxt
            and len(nxt[1]) == 1
            and sources[nxt[0]] == src
            and gap < 0.55
            and end >= nxt[0] - 0.04
        ):
            to = nxt[1][0]
            delta = to[2] - pitch
            if string == to[4] and 1 <= abs(delta) <= 4:
                if (
                    min(fret, to[5]) > 0
                    and abs(path[-1] - delta) < 0.4
                    and abs(path[0]) < 0.35
                    and np.mean(np.diff(path) * np.sign(delta) > -0.08) > 0.8
                ):
                    mark.append("Slide")
                    if "Bend" in maybe:
                        maybe.remove("Bend")
                elif abs(path[-1]) < 0.4 and to[3] < 0.7 * rows[0][3]:
                    maybe.append("Hammer-on" if delta > 0 else "Pull-off")
        if performance is not None and ("Vibrato" in mark or "Slide" in mark):
            performance[t, pitch]["curve"] = (
                path if "Slide" in mark else path - np.median(path)
            )
    if damped:
        # A short pluck alone is ambiguous. Confirm repeated strong damping
        # of the played partials within a local run; preserve isolated guesses.
        candidates = np.array(
            [t for t, _, marks, _ in result if "PM" in marks and t in damped]
        )
        ratios = np.array([damped[t] for t in candidates])
        for t, _, marks, maybe in result:
            if "PM" not in marks:
                continue
            local = ratios[abs(candidates - t) <= 0.55]
            if len(local) < 3 or np.median(local) > 0.20 or damped[t] > 0.40:
                marks.remove("PM")
                maybe.append("PM")
    return result


def annotate(root, dest, out, layers, *, analyses=None):
    from contextlib import nullcontext

    report = (
        (dest / "Expression.csv").open("w", encoding="utf-8-sig", newline="")
        if dest is not None else nullcontext()
    )
    with report as stream:
        write = csv.writer(stream, delimiter=";").writerow if stream else (lambda row: None)
        write(["Гитара", "Такт", "Секунды", "Слой", "Приёмы", "Гипотезы", "MIDI"])
        for role, (part, (setup, notes)) in enumerate(
            zip(root.findall("part"), out, strict=True)
        ):
            pitches = {}
            for t, _, pitch, *_ in notes:
                pitches.setdefault(t, []).append(pitch)
            events = (
                analyse(setup, notes, layers) if analyses is None else analyses[role]
            )
            groups = [(m, g) for m in part.findall("measure") for g in fresh_groups(m)]
            previous = set()
            for i, ((m, g), (t, src, marks, maybe)) in enumerate(
                zip(groups, events, strict=True)
            ):
                attack = sorted(pitches[t])
                write(
                    [
                        part.get("id"),
                        m.get("number"),
                        round(t, 4),
                        src + 1,
                        ", ".join(marks),
                        ", ".join(maybe),
                        " ".join(map(str, attack)),
                    ]
                )
                for note in g:
                    tech = note.find("notations/technical")
                    if "Bend" in marks:
                        ET.SubElement(
                            ET.SubElement(tech, "bend"), "bend-alter"
                        ).text = "1"
                    if "Dead" in marks:
                        ET.SubElement(tech, "stopped")
                        head = ET.Element("notehead")
                        head.text = "x"
                        note.insert(list(note).index(note.find("staff")), head)
                    if "PM" in marks:
                        ET.SubElement(ET.SubElement(note, "play"), "mute").text = "palm"
                marks_node = g[0].find("notations")
                for name in ("Accent", "Staccato"):
                    if name in marks:
                        ET.SubElement(
                            ET.SubElement(marks_node, "articulations"), name.lower()
                        )
                if "Slide" in marks:
                    ET.SubElement(marks_node, "slide", type="start")
                    ET.SubElement(
                        groups[i + 1][1][0].find("notations"), "slide", type="stop"
                    )
                for name in ("PM", "Let ring", "Vibrato"):
                    if name in marks and name not in previous:
                        direction = ET.Element("direction", placement="above")
                        ET.SubElement(
                            ET.SubElement(direction, "direction-type"), "words"
                        ).text = "P.M." if name == "PM" else name
                        # Directions must precede the entire chord, including held notes.
                        k = list(m).index(g[0])
                        while k and m[k].find("chord") is not None:
                            k -= 1
                        m.insert(k, direction)
                previous = set(marks)
    ET.indent(root)
