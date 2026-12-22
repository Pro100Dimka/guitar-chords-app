"""Final notation pass for FreeTune's own single-voice guitar MusicXML."""

import xml.etree.ElementTree as ET
from collections import defaultdict
from functools import partial

from fretboard import hand
from metrical_score import chunks, tuplets
from pulse import PPQ
from score_xml import HEADER, tag, write_voice


def midi(node, prefix=""):
    return (
        12 * (1 + int(node.findtext(prefix + "octave")))
        + "C D EF G A B".index(node.findtext(prefix + "step"))
        + int(node.findtext(prefix + "alter", "0"))
    )


def unpack(part):
    events = []
    steps = {}
    bars = []
    held = {}
    tick = 0
    for m in part.findall("measure"):
        base = tick
        for note in m.findall("note"):
            d = int(note.findtext("duration"))
            if note.find("chord") is None:
                start = tick
                tick += d
                if note.find("time-modification") is not None:
                    steps[start // PPQ] = min(steps.get(start // PPQ, d), d)
            if note.find("pitch") is None:
                continue
            p = midi(note.find("pitch"))
            s = int(note.findtext("notations/technical/string"))
            f = int(note.findtext("notations/technical/fret"))
            if note.find("tie[@type='stop']") is not None:
                e = held.pop((s, p))
                if e["tick"] + e["ticks"] != start:
                    raise ValueError("Gap in tie")
                e["ticks"] += d
            else:
                e = {"tick": start, "ticks": d, "midi": p, "string": s, "fret": f}
                events.append(e)
            if note.find("tie[@type='start']") is not None:
                held[s, p] = e
        bars.append({"tick": base, "ticks": tick - base})
    if held:
        raise ValueError("Open tie")
    return events, steps, bars


def place(e, main, tuning, steps):
    start = e["tick"]
    end = start + e["ticks"]
    if not any(a["tick"] == start for a in main):
        return False
    for edge in (start, end):
        if edge % steps.get(edge // PPQ, PPQ // 16):
            return False
    sounding = [n for n in main if n["tick"] < end and n["tick"] + n["ticks"] > start]
    if any(n["midi"] == e["midi"] for n in sounding):
        return False
    for i in reversed(range(len(tuning))):
        f = e["midi"] - tuning[i]
        if not 0 <= f <= 24 or any(n["string"] == 6 - i for n in sounding):
            continue
        valid = True
        for at in {start, *(n["tick"] for n in sounding if n["tick"] >= start)}:
            shape = [-1] * 6
            for n in sounding:
                if n["tick"] <= at < n["tick"] + n["ticks"]:
                    shape[6 - n["string"]] = n["fret"]
            frets = [v for v in shape if v > 0]
            if f and (not frets or abs(f - min(frets)) > 3):
                valid = False
                break
            shape[i] = f
            if hand(tuple(shape)) is None:
                valid = False
                break
        if valid:
            main.append({**e, "string": 6 - i, "fret": f})
            return True
    return False


def prune(main, secondary, tuning, steps, width, protected=()):
    """Treat a tied note as one attack. Never thin the primary guitar."""
    groups = defaultdict(list)
    for n in secondary:
        groups[n["tick"]].append(n)
    times = sorted(groups)
    by_bar = defaultdict(list)
    for n in secondary:
        for bar in range(n["tick"] // width, (n["tick"] + n["ticks"] - 1) // width + 1):
            by_bar[bar].append(n)
    keep = []
    moved = removed = 0
    prev_end = -10 * width
    for i, t in enumerate(times):
        group = groups[t]
        end = t + max(e["ticks"] for e in group)
        after = times[i + 1] if i + 1 < len(times) else end + 10 * width
        gap = max(2 * PPQ, width // 2)
        isolated = t - prev_end >= gap and after - end >= gap
        prev_end = max(prev_end, end)
        bar = t // width
        island = (
            not by_bar.get(bar - 1)
            and not by_bar.get(bar + 1)
            and len(by_bar[bar]) <= 2
            and len({n["midi"] for n in by_bar[bar]}) == 1
        )
        if bar in protected or not (isolated or island) or len(group) > 2:
            keep.extend(group)
            continue
        backing = [a for a in main if a["tick"] < end and a["tick"] + a["ticks"] > t]
        duplicate = all(
            any(a["midi"] == e["midi"] and a["tick"] < t + e["ticks"] for a in backing)
            for e in group
        )
        if not backing or (not duplicate and not island and end - t > PPQ):
            keep.extend(group)
            continue
        for e in group:
            if place(e, main, tuning, steps):
                moved += 1
            else:
                removed += 1
    main.sort(key=lambda e: e["tick"])
    return keep, moved, removed


def rewrite(part, events, steps, bars):
    used = {
        v // PPQ for e in events for v in (e["tick"], e["tick"] + e["ticks"]) if v % PPQ
    }
    steps = {b: s for b, s in steps.items() if b in used}
    for m, bar in zip(part.findall("measure"), bars, strict=True):
        for n in m.findall("note"):
            m.remove(n)
        start = bar["tick"]
        active = [
            e
            for e in events
            if e["tick"] < start + bar["ticks"] and e["tick"] + e["ticks"] > start
        ]
        if not active:
            rest = tag(m, "note")
            tag(rest, "rest", measure="yes")
            tag(rest, "duration", bar["ticks"])
            tag(rest, "voice", 1)
        else:
            write_voice(m, bar, active, 1, partial(chunks, steps=steps))
            tuplets(m, steps, start)
        if (
            sum(
                int(n.findtext("duration"))
                for n in m.findall("note")
                if n.find("chord") is None
            )
            != bar["ticks"]
        ):
            raise ValueError("Measure length changed")


def clean(root, protected=()):
    parts = root.findall("part")
    first = parts[0]
    main, steps, bars = unpack(first)
    staff = first.find("measure/attributes/staff-details")
    tuning = [
        midi(n, "tuning-") + int(staff.findtext("capo", "0"))
        for n in staff.findall("staff-tuning")
    ]
    for part in parts[1:]:
        notes, grid, rows = unpack(part)
        if bars != rows:
            raise ValueError("Unsynchronized parts")
        keep, moved, removed = prune(
            main, notes, tuning, steps, bars[0]["ticks"], protected
        )
        print(part.get("id"), "moved", moved, "removed", removed, "kept", len(keep))
        if keep:
            rewrite(part, keep, grid, rows)
        else:
            listing = root.find("part-list")
            listing.remove(listing.find(f"score-part[@id='{part.get('id')}']"))
            root.remove(part)
    rewrite(first, main, steps, bars)
    ET.indent(root)


def finish(source, dest):
    root = ET.parse(source).getroot()
    clean(root)
    dest.write_bytes(HEADER + ET.tostring(root, encoding="utf-8"))


def editor_score(root):
    """Prepare Direct's single-voice parts for editing, keeping raw GP6 intact."""
    from bisect import bisect_left
    from copy import deepcopy
    from fractions import Fraction
    from math import gcd

    from music21 import note, stream, tie

    result = deepcopy(root)
    identification = ET.Element("identification")
    tag(tag(identification, "encoding"), "software", "FreeTune Direct")
    result.insert(list(result).index(result.find("part-list")), identification)
    for part in result.findall("part"):
        if part.find(".//unpitched") is not None or part.find(".//pitch") is None:
            continue
        events, steps, bars = unpack(part)
        steps = {beat: gcd(size, PPQ) for beat, size in steps.items()}
        lanes = defaultdict(stream.Stream)
        originals = {}
        directions = defaultdict(list)
        tick = 0
        for m in part.findall("measure"):
            for n in m:
                if n.tag == "direction" and n.find("direction-type/words") is not None:
                    directions[tick].append(n)
                if n.tag != "note":
                    continue
                length = int(n.findtext("duration"))
                if n.find("chord") is None:
                    at = tick
                    tick += length
                if n.find("pitch") is None:
                    continue
                string = int(n.findtext("notations/technical/string"))
                value = note.Note(midi(n.find("pitch")), quarterLength=Fraction(length, PPQ))
                start = n.find("tie[@type='start']") is not None
                stop = n.find("tie[@type='stop']") is not None
                if start or stop:
                    value.tie = tie.Tie("continue" if start and stop else "start" if start else "stop")
                if not stop:
                    originals[at, string] = n
                lanes[string].insert(Fraction(at, PPQ), value)
        ends = {}
        for string, lane in lanes.items():
            lane.stripTies(inPlace=True)
            for value in lane.notes:
                ends[round(value.offset*PPQ), string] = round(value.quarterLength*PPQ)
        if any(ends.get((e["tick"], e["string"])) != e["ticks"] for e in events):
            raise ValueError("String tie mismatch")
        # The vocal writer can combine binary and ternary subdivisions in
        # one beat. Keep its exact notation when the guitar grid cannot.
        if any(PPQ // size not in (3, 6, 12) for size in steps.values()):
            continue
        attacks = sorted({e["tick"] for e in events})
        edges = set(attacks) | {b["tick"]+b["ticks"] for b in bars}
        # Never shift an attack. Give nearly simultaneous releases one edge,
        # without extending a string through its next pluck.
        ordered = sorted(edges)
        for e in events:
            t = e["tick"]
            end = t + ends[t, e["string"]]
            i = bisect_left(ordered, end)
            nearby = [v for v in ordered[max(0, i-1):i+1] if v > t]
            if nearby:
                best = min(nearby, key=lambda v: abs(v-end))
                if abs(best-end) <= PPQ//8:
                    e["ticks"] = best-t
        for m in part.findall("measure"):
            for d in m.findall("direction"):
                if d.find('direction-type/words') is not None:
                    m.remove(d)
        rewrite(part, events, steps, bars)
        tick = 0
        for m in part.findall("measure"):
            for n in m.findall("note"):
                if n.find("chord") is None:
                    at = tick
                    for direction in directions.pop(at, []):
                        m.insert(list(m).index(n), direction)
                    tick += int(n.findtext("duration"))
                if n.find("pitch") is None or n.find("tie[@type='stop']") is not None:
                    continue
                src = originals[at, int(n.findtext("notations/technical/string"))]
                for art in src.findall("notations/articulations"):
                    n.find("notations").append(deepcopy(art))
                for play in src.findall("play"):
                    n.append(deepcopy(play))
        check, _, new_bars = unpack(part)
        if check != events or bars != new_bars:
            raise ValueError("Editor score changed attacks or measures")
    return result
