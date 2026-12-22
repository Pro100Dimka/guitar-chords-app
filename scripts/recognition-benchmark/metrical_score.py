"""Meter-aware notation of one fresh, playable transcription."""

import xml.etree.ElementTree as ET
from bisect import bisect_left
from collections import defaultdict
from functools import lru_cache, partial
from itertools import groupby
from math import gcd

import numpy as np
from fretboard import hand
from notation import VALUES
from pulse import PPQ
from score_xml import HEADER, attributes, guitar_sound, tag, write_voice


def timeline(ctx, duration, origin=None):
    if ctx is None:
        raise ValueError("No reliable beat grid")
    beats = ctx.ticks
    width = ctx.count
    step = np.median(np.diff(beats))
    # Back up to a full measure so a pickup retains its phase in GP6.
    first = ctx.phase
    while beats[0] + first * step > 0.025:
        first -= width
    while first + width <= 0 and beats[0] + (first + width) * step <= 0.025:
        first += width
    end = len(beats) - 1
    while beats[-1] + (end - len(beats) + 1) * step < duration:
        end += 1
    end += (first - end) % width
    axis = np.r_[
        beats[0] + np.arange(first, 0) * step,
        beats,
        beats[-1] + np.arange(1, end - len(beats) + 2) * step,
    ]
    if origin is not None:
        # Trim the shared lead-in. Keep every subsequent measured beat in place.
        nearest = int(np.argmin(abs(axis - origin)))
        stop = np.searchsorted(axis, duration)
        axis = np.r_[origin, axis[nearest + 1 : stop + 1]]
        padding = (1 - len(axis)) % width if len(axis) > 1 else width
        axis = np.r_[axis, axis[-1] + np.arange(1, padding + 1) * step]
    bars = []
    for i in range(0, len(axis) - 1, width):
        seconds = axis[i + width] - axis[i]
        bars.append(
            {"tick": i * PPQ, "ticks": width * PPQ, "bpm": 60 * width / seconds}
        )
    return axis, bars


def playback_grid(axis, width):
    """Quantize to the same integer tempo that GP plays within each measure."""
    played = [float(axis[0])]
    tempos = []
    for stop in axis[width::width]:
        start = played[-1]
        remaining = stop - start
        if remaining <= 0:
            raise ValueError("Non-increasing measure boundaries")
        bpm = max(1, round(60 * width / remaining))
        # Avoid a printed tempo change if the previous tempo still lands
        # within a single short analysis window of the measured downbeat.
        if tempos and abs(60 * width / tempos[-1] - remaining) <= 0.015:
            bpm = tempos[-1]
        tempos.append(bpm)
        played.extend(start + np.arange(1, width + 1) * (60 / bpm))
    return np.asarray(played), tempos


DIVISIONS = (
    (2, 0),
    (4, 0.004),
    (3, 0.005),
    (8, 0.012),
    (6, 0.014),
    (12, 0.025),
    (16, 0.028),
)


def subdivision(points, seconds=0.4):
    """Choose the simplest pulse subdivision explaining the actual attacks."""
    if not points:
        return 2, []
    best = None
    for count, penalty in DIVISIONS:
        if len(points) > count:
            continue
        # Strict ordering prevents a second attack becoming a chord.
        slots = np.rint(np.array(points) * count).astype(int)
        for j in range(len(points)):
            slots[j] = min(
                max(slots[j], slots[j - 1] + 1 if j else 0), count - len(points) + j
            )
        # Cap the timing error bought by simpler notation on slow pulses.
        # An eighth of a beat at 75 BPM is already a full 100 ms.
        cost = np.sum((slots / count - points) ** 2) + penalty * min(
            1, (0.4 / seconds) ** 2
        )
        if best is None or cost < best[0]:
            best = cost, count, slots.tolist()
    if best is None:
        raise ValueError("More than 16 attacks in one pulse")
    return best[1:]


def attack_beats(pulse, axis):
    """Share the anticipation window between technique and notation."""
    return np.minimum(np.floor(pulse + 0.09).astype(int), len(axis) - 2)


def joint_subdivision(left, right, shared, seconds):
    """Place shared attacks on common ticks, allowing independent subdivisions."""
    voices = (left, right)
    scale = min(1, (0.4 / seconds) ** 2)

    @lru_cache(None)
    def fit(voice, count, start, stop, lower, upper):
        # Cheapest strictly ordered placement in a gap between shared attacks.
        if start == stop:
            return 0, ()
        point = voices[voice][start]
        return min(
            (
                (error + (slot / count - point) ** 2, (slot, *tail))
                for slot in range(lower, upper - (stop - start) + 1)
                for error, tail in [fit(voice, count, start + 1, stop, slot + 1, upper)]
            ),
            default=(float("inf"), ()),
        )

    best = None
    for a, pa in DIVISIONS:
        for b, pb in DIVISIONS:
            common = gcd(a, b)
            penalty = (pa + pb) * scale
            if (
                a < len(left)
                or b < len(right)
                or common < len(shared)
                or (best and penalty >= best[0])
            ):
                continue
            states = {(-1, -1): (penalty, (), ())}
            i = j = 0
            for m, n in [*shared, (len(left), len(right))]:
                end = m == len(left)
                point = 1.0 if end else left[m]
                following = {}
                for slot in [common] if end else range(common):
                    x, y = slot * a // common, slot * b // common
                    for (u, v), (cost, xs, ys) in states.items():
                        if x - u <= m - i or y - v <= n - j:
                            continue
                        dx, first = fit(0, a, i, m, u + 1, x)
                        dy, second = fit(1, b, j, n, v + 1, y)
                        total = cost + dx + dy + 2 * (slot / common - point) ** 2
                        if (x, y) not in following or total < following[x, y][0]:
                            following[x, y] = total, (*xs, *first, x), (*ys, *second, y)
                states = following
                i, j = m + 1, n + 1
            if states:
                cost, xs, ys = states[a, b]
                if best is None or cost < best[0]:
                    best = cost, (a, xs[:-1]), (b, ys[:-1])
    return best[1:] if best else None


def attack_plan(axis, notes):
    starts = sorted({n[0] for n in notes})
    pulse = np.interp(starts, axis, np.arange(len(axis)))
    blocks = defaultdict(list)
    for i, beat in enumerate(attack_beats(pulse, axis)):
        beat = int(beat)
        blocks[beat].append(i)
    plan = {}
    for beat, ids in blocks.items():
        points = [float(pulse[j] - beat) for j in ids]
        plan[beat] = (
            [starts[j] for j in ids],
            points,
            subdivision(points, axis[beat + 1] - axis[beat]),
        )
    return plan


def align_attacks(axis, left, right):
    for beat in left.keys() & right.keys():
        tx, x, (a, xs) = left[beat]
        ty, y, (b, ys) = right[beat]
        shared = [(i, ty.index(t)) for i, t in enumerate(tx) if t in ty]
        if not any(xs[i] * b != ys[j] * a for i, j in shared):
            continue
        joint = joint_subdivision(x, y, shared, axis[beat + 1] - axis[beat])
        if joint:
            left[beat], right[beat] = (tx, x, joint[0]), (ty, y, joint[1])


def quantize(axis, notes, plan=None):
    by_time = defaultdict(list)
    for n in notes:
        by_time[n[0]].append(n)
    starts = sorted(by_time)
    steps = {}
    attacks = []
    if plan is None:
        plan = attack_plan(axis, notes)
    for beat, (_, _, (count, slots)) in plan.items():
        steps[beat] = PPQ // count
        attacks.extend(beat * PPQ + s * steps[beat] for s in slots)
    # Endpoints share an ordered grid with attacks. Held strings cannot be
    # extended across another attack unless they actually rang through it.
    grid = []
    refinements = {}
    for i in range(len(axis) - 1):
        # Short releases can fall between sixteenths even when all attacks
        # are eighths. Keep triplets on their original complete groups.
        step = steps.get(i, PPQ // 4)
        if step == PPQ // 2:
            step = PPQ // 4
        # Don't introduce release-only divisions shorter than the
        # minimum detected note. Keep fine divisions required by attacks.
        if step == PPQ // 4 and axis[i + 1] - axis[i] >= 8 * 0.055:
            step = PPQ // 8
        count = PPQ // step
        seconds = axis[i + 1] - axis[i]
        if count in (3, 6, 8) and seconds >= 2 * count * 0.055:
            for extra in range(i * PPQ + step // 2, (i + 1) * PPQ, step):
                refinements[extra] = 0.035 * PPQ / seconds
            step //= 2
        grid.extend(range(i * PPQ, (i + 1) * PPQ, step))
    grid.append((len(axis) - 1) * PPQ)
    attack_ticks = set(attacks)
    releases = set()
    result = []
    for time, tick in zip(starts, attacks, strict=True):
        # Decide all strings of a chord against the same preceding edges,
        # independent of their order in the fingering.
        chord_stops = []
        for _, end, pitch, velocity, string, fret in by_time[time]:
            target = np.interp(end, axis, np.arange(len(axis))) * PPQ
            upper = bisect_left(starts, end)
            limit = attacks[upper] if upper < len(starts) else grid[-1]
            idx = bisect_left(grid, target)
            candidates = {
                grid[max(0, idx - 1)],
                grid[idx],
                grid[bisect_left(grid, tick) + 1],
                limit,
            }
            # Keep the two coarser alternatives when one of the nearest
            # edges would require a finer tuplet group or a 64th.
            for j in (idx - 1, idx):
                if grid[j] in refinements:
                    candidates.update((grid[j - 1], grid[j + 1]))

            # Prefer existing attack edges and simple values for ties.
            # A clearly earlier release should still leave a rest.
            def release_cost(v, target=target, limit=limit):
                error = abs(v - target)
                if v % (PPQ // 4) and v not in attack_ticks:
                    error += 0.03 * PPQ
                if v == limit or v % PPQ == 0:
                    error -= 0.03 * PPQ
                if v in releases:
                    error -= 0.03 * PPQ
                else:
                    error += refinements.get(v, 0)
                return error

            stop = min(
                (
                    v
                    for v in candidates
                    if tick < v <= max(limit, grid[bisect_left(grid, tick) + 1])
                ),
                key=release_cost,
            )
            chord_stops.append(stop)
            result.append(
                {
                    "tick": int(tick),
                    "ticks": int(stop - tick),
                    "midi": int(pitch),
                    "string": 6 - string,
                    "fret": fret,
                }
            )
        releases.update(chord_stops)
    resolve_releases(result)
    # Only split a triplet group when a surviving release needs it.
    for event in result:
        stop = event["tick"] + event["ticks"]
        beat = stop // PPQ
        step = steps.get(beat, PPQ // 4)
        if PPQ // step in (3, 6) and stop % step:
            steps[beat] = step // 2
    return result, steps


def resolve_releases(events):
    """A delayed strum can leave its predecessor ringing after snapping."""
    held = []
    for tick, group in groupby(events, key=lambda e: e["tick"]):
        current = list(group)
        shape = [-1] * 6
        for e in current:
            s = 6 - e["string"]
            if shape[s] != -1:
                raise ValueError("Two attacks share a string")
            shape[s] = e["fret"]
        if hand(tuple(shape)) is None:
            raise ValueError("Impossible grip at attack")
        for e in held:
            if e["tick"] + e["ticks"] <= tick:
                continue
            s = 6 - e["string"]
            new = shape.copy()
            new[s] = e["fret"]
            if (
                shape[s] != -1
                or hand(tuple(new)) is None
                or any(n["midi"] == e["midi"] for n in current)
            ):
                e["ticks"] = tick - e["tick"]
            else:
                shape = new
                current.append(e)
        held = current


@lru_cache(maxsize=2048)
def binary_durations(phase, length):
    """Minimize ties first, then prefer readable beat boundaries."""
    if not length:
        return 0, ()
    candidates = []
    for size, value in VALUES.items():
        if value.endswith("T") or size > length:
            continue
        after = (phase + size) % PPQ
        cost, tail = binary_durations(after, length - size)
        cost += (
            1 + (0.1 if after and tail else 0) + (0.04 if value.endswith(".") else 0)
        )
        candidates.append((cost, (-size, *tail)))
    return min(candidates)


def chunks(start, end, steps):
    while start < end:
        beat = start // PPQ
        step = steps.get(beat, PPQ // 4)
        if PPQ // step in (3, 6, 12):
            # write_voice splits on every attack and release. A complete
            # group inside this span is a plain hold or rest, even if the
            # neighbouring group in the same beat needs triplet notation.
            group = 3 * step
            if start % group == 0 and end - start >= group:
                size = min(end - start, (beat + 1) * PPQ - start) // group * group
                yield start, size, VALUES[size]
                start += size
                continue
            # Keep the complete tuplet group, including rests and tied notes.
            # A two-slot hold is a single longer tuplet note, not a new
            # tied copy of every string. Never cross the group boundary.
            remaining = 3 - (start // step) % 3
            size = 2 * step if remaining >= 2 and end - start >= 2 * step else step
            yield start, size, VALUES[size]
            start += size
            continue
        limit = end
        if start % PPQ:
            limit = min(end, (beat + 1) * PPQ)
        else:
            for j in range(beat + 1, (end + PPQ - 1) // PPQ):
                if PPQ // steps.get(j, PPQ // 4) in (3, 6, 12):
                    limit = j * PPQ
                    break
        for negative in binary_durations(start % PPQ, limit - start)[1]:
            size = -negative
            yield start, size, VALUES[size]
            start += size


def tuplets(measure, steps, offset):
    for n in measure.findall("note"):
        if n.find("chord") is not None:
            continue
        duration = int(n.findtext("duration"))
        if n.find("time-modification") is not None:
            step = steps[offset // PPQ]
            start = (offset // step) % 3
            end = start + duration // step
            if duration % step or end > 3:
                raise ValueError("Partial triplet")
            if start == 0 or end == 3:
                marks = n.find("notations")
                if marks is None:
                    marks = tag(n, "notations")
                tag(marks, "tuplet", type="start" if start == 0 else "stop")
        offset += duration


def build_score(
    title,
    ctx,
    duration,
    written,
    acoustic=False,
    *,
    protected=(),
    origin=None,
    chord_names=None,
    band=None,
    quantized=False,
):
    axis, bars = timeline(ctx, duration, origin)
    axis, tempos = playback_grid(axis, ctx.count)
    root = ET.Element("score-partwise", version="2.0")
    tag(root, "movement-title", title)
    listing = tag(root, "part-list")
    fifths = ((ctx.key % 12 + (3 if ctx.key >= 12 else 0)) * 7 + 5) % 12 - 5
    plans = [] if quantized else [attack_plan(axis, notes) for _, notes in written]
    if len(plans) == 2:
        align_attacks(axis, *plans)
    if band is not None and not quantized:
        from direct_band import sync_notation

        sync_notation(axis, plans, band[1], band[2])
    for i, (setup, notes) in enumerate(written, 1):
        ident = f"P{i}"
        p = tag(listing, "score-part", id=ident)
        tag(
            p,
            "part-name",
            setup.get("role", "Акустическая гитара" if acoustic else f"Гитара {i}"),
        )
        guitar_sound(p, ident + "-I1", i)
        part = tag(root, "part", id=ident)
        events, steps = (notes, {}) if quantized else quantize(axis, notes, plans[i - 1])
        tempo = None
        for j, bar in enumerate(bars):
            measure = tag(part, "measure", number=str(j + 1))
            if not j:
                attributes(measure, setup, {"meter": [ctx.count, 4]})
                key = ET.Element("key")
                tag(key, "fifths", fifths)
                tag(key, "mode", "minor" if ctx.key >= 12 else "major")
                measure.find("attributes").insert(1, key)
            bpm = tempos[j]
            if i == 1 and tempo != bpm:
                tempo = bpm
                d = tag(measure, "direction")
                met = tag(tag(d, "direction-type"), "metronome")
                tag(met, "beat-unit", "quarter")
                tag(met, "per-minute", tempo)
                tag(d, "sound", tempo=str(tempo))
            start = bar["tick"]
            active = [
                e
                for e in events
                if e["tick"] < start + bar["ticks"] and e["tick"] + e["ticks"] > start
            ]
            if active:
                write_voice(measure, bar, active, 1, partial(chunks, steps=steps))
                tuplets(measure, steps, start)
            else:
                rest = tag(measure, "note")
                tag(rest, "rest", measure="yes")
                tag(rest, "duration", bar["ticks"])
                tag(rest, "voice", 1)
            total = sum(
                int(n.findtext("duration"))
                for n in measure.findall("note")
                if n.find("chord") is None
            )
            if total != bar["ticks"]:
                raise ValueError("Incomplete measure")
    if quantized:
        return root
    if chord_names is not None:
        # Already separated by technique. Reassigning isolated attacks here
        # would merge the picked voice back into the chord shapes.
        from chord_performance import add_harmony

        for part, (_, notes), names in zip(
            root.findall("part"), written, chord_names, strict=True
        ):
            add_harmony(part, notes, names)
    elif any(setup.get("role") for setup, _ in written):
        from score_cleanup import clean

        clean(root, protected)
    return root


def save(path, title, ctx, duration, written, acoustic=False, **options):
    root = build_score(title, ctx, duration, written, acoustic, **options)
    ET.indent(root)
    path.write_bytes(
        HEADER + ET.tostring(root, encoding="us-ascii", xml_declaration=False)
    )
    print(
        path,
        len(root.findall("part[1]/measure")),
        "measures",
        len(written),
        "parts",
        flush=True,
    )


def combine(score, extra, dest):
    """Join independently processed guitars from the same timed recording."""
    root = ET.parse(score).getroot()
    other = ET.parse(extra).getroot()
    if root.findtext("movement-title") != other.findtext("movement-title"):
        raise ValueError("Different recordings")
    reference = root.find("part")
    incoming = other.find("part")

    def signature(part):
        return [
            (
                m.get("number"),
                m.findtext("attributes/time/beats"),
                m.findtext("attributes/time/beat-type"),
                m.findtext("direction/direction-type/metronome/per-minute"),
                sum(
                    int(n.findtext("duration"))
                    for n in m.findall("note")
                    if n.find("chord") is None
                ),
            )
            for m in part.findall("measure")
        ]

    if signature(reference) != signature(incoming):
        raise ValueError("Different measure or tempo maps")
    listing = root.find("part-list")
    for part in other.findall("part"):
        i = len(listing) + 1
        info = tag(listing, "score-part", id=f"P{i}")
        source = other.find(f"part-list/score-part[@id='{part.get('id')}']")
        tag(info, "part-name", source.findtext("part-name"))
        guitar_sound(info, f"P{i}-I1", i)
        part.set("id", f"P{i}")
        for m in part.findall("measure"):
            for d in m.findall("direction"):
                if d.find("sound[@tempo]") is not None:
                    m.remove(d)
        root.append(part)
    ET.indent(root)
    with dest.open("xb") as stream:
        stream.write(HEADER + ET.tostring(root, encoding="utf-8"))


if __name__ == "__main__":
    from argparse import ArgumentParser
    from pathlib import Path

    parser = ArgumentParser(description=combine.__doc__)
    parser.add_argument("score", type=Path)
    parser.add_argument("extra", type=Path)
    parser.add_argument("dest", type=Path)
    combine(**vars(parser.parse_args()))
