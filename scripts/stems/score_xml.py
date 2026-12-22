"""Uncompressed MusicXML for guitar editors, including Guitar Pro 6."""
import xml.etree.ElementTree as ET
from bisect import bisect_right
from math import isfinite

from notation import chunks, NAMES, VALUES
from pulse import PPQ

TYPES = {1: "whole", 2: "half", 4: "quarter", 8: "eighth", 16: "16th",
         32: "32nd", 64: "64th"}
HEADER = (b'<?xml version="1.0" encoding="UTF-8"?>\n'
          b'<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 2.0 Partwise//EN" '
          b'"http://www.musicxml.org/dtds/partwise.dtd">\n')


def tag(parent, key, value=None, **attrs):
    child = ET.SubElement(parent, key, attrs)
    if value is not None:
        child.text = str(value)
    return child


def pitch(parent, midi, prefix=""):
    name = NAMES[midi % 12]
    tag(parent, prefix+"step", name[0])
    if len(name) > 1:
        tag(parent, prefix+"alter", 1 if name[1] == "#" else -1)
    tag(parent, prefix+"octave", midi//12-1)


def attributes(measure, setup, grid):
    attrs = tag(measure, "attributes")
    tag(attrs, "divisions", PPQ)
    time = tag(attrs, "time")
    tag(time, "beats", grid["meter"][0])
    tag(time, "beat-type", grid["meter"][1])
    clef = tag(attrs, "clef", number="1")
    tag(clef, "sign", "TAB")
    tag(clef, "line", len(setup["tuning"])-1)
    details = tag(attrs, "staff-details")
    tag(details, "staff-lines", len(setup["tuning"]))
    # MusicXML tuning lines run low to high, technical strings high to low.
    for line, midi in enumerate(setup["tuning"], 1):
        pitch(tag(details, "staff-tuning", line=str(line)), midi, "tuning-")
    if setup["capo"]:
        tag(details, "capo", setup["capo"])


def write_note(measure, tick, duration, value, voice, event=None, chord=False, drum=None):
    techniques = event.get("techniques", ()) if event is not None and not drum else ()
    if "palmMute" in techniques and not chord and tick == event["tick"]:
        direction = tag(measure, "direction", placement="above")
        tag(tag(direction, "direction-type"), "words", "P.M.")
    note = tag(measure, "note")
    if chord:
        tag(note, "chord")
    ties = []
    if drum:
        instrument, position, velocity, sample = drum
        note.set("dynamics", str(round(velocity*100/90, 2)))
        unpitched = tag(note, "unpitched")
        tag(unpitched, "display-step", position[0])
        tag(unpitched, "display-octave", position[1])
    elif "deadNote" in techniques and "midi" not in event:
        unpitched = tag(note, "unpitched")
        tag(unpitched, "display-step", "B")
        tag(unpitched, "display-octave", 4)
    elif event is None:
        tag(note, "rest")
    else:
        pitch(tag(note, "pitch"), event["midi"])
        if event["tick"] < tick:
            ties.append("stop")
        if tick+duration < event["tick"]+event["ticks"]:
            ties.append("start")
    tag(note, "duration", duration)
    for kind in ties:
        tag(note, "tie", type=kind)
    if drum:
        tag(note, "instrument", id=instrument)
    tag(note, "voice", voice)
    tag(note, "type", TYPES[int(value.split("/")[-1].rstrip(".T"))])
    if value.endswith("."):
        tag(note, "dot")
    if value.endswith("T"):
        mod = tag(note, "time-modification")
        tag(mod, "actual-notes", 3)
        tag(mod, "normal-notes", 2)
    if "deadNote" in techniques:
        tag(note, "notehead", "x")
    if drum and position in ("G5", "F5"):
        head = tag(note, "notehead", "circle-x" if sample == "hatOpen" else "x")
        if sample == "cymbal":
            head.set("font-weight", "bold")
    tag(note, "staff", 1)
    if event is not None and (ties or "string" in event):
        marks = tag(note, "notations")
        for kind in ties:
            tag(marks, "tied", type=kind)
        if "string" in event:
            tech = tag(marks, "technical")
            tag(tech, "string", event["string"])
            tag(tech, "fret", event["fret"])
    return note


def assign_voices(notes):
    # Some readers key ties by voice and pitch, ignoring string number.
    # Keep overlapping unisons in distinct voices, including across barlines.
    busy = {}
    voices = []
    for event in notes:
        ends = busy.setdefault(event["midi"], [0]*4)
        voice = next((i for i, end in enumerate(ends) if end <= event["tick"]), None)
        if voice is None:
            # GP6 supports four voices. Preserve exceptional fifth unisons
            # with explicit string numbers in the first voice.
            voice = 0
        ends[voice] = max(ends[voice], event["tick"]+event["ticks"])
        voices.append(voice+1)
    return voices


def vocal_chunks(start, end):
    # A binary interval like 660 ticks must not become a 640-tick triplet
    # followed by a 20-tick triplet in an unrelated subdivision.
    if (end-start) % (PPQ//16):
        yield from chunks(start, end)
        return
    while start < end:
        size = max(n for n in VALUES if n <= end-start and n % (PPQ//16) == 0)
        yield start, size, VALUES[size]
        start += size


def write_voice(measure, bar, events, voice, split=chunks):
    # Split only at starts, releases and barlines. Tie continuing strings.
    start, end = bar["tick"], bar["tick"]+bar["ticks"]
    edges = {start, end}
    for event in events:
        edges.update((max(event["tick"], start), min(event["tick"]+event["ticks"], end)))
    times = sorted(edges)
    for a, b in zip(times, times[1:]):
        active = [e for e in events if e["tick"] <= a < e["tick"]+e["ticks"]]
        # A sustaining string may precede a new muted stroke in this voice.
        if len(active) > 1 and active[0]["tick"] < a:
            for j, e in enumerate(active):
                if e["tick"] == a and "palmMute" in e.get("techniques", ()):
                    active.insert(0, active.pop(j))
                    break
        for at, size, value in split(a, b):
            if not active:
                write_note(measure, at, size, value, voice)
            for k, event in enumerate(active):
                write_note(measure, at, size, value, voice, event, k > 0)


def guitar_sound(part, inst, channel, volume=85):
    tag(tag(part, "score-instrument", id=inst), "instrument-name", "Acoustic Guitar")
    midi = tag(part, "midi-instrument", id=inst)
    tag(midi, "midi-channel", channel)
    tag(midi, "midi-program", 26)
    tag(midi, "volume", volume)


def write_bass(root, parts, grid, bass, gp6):
    name = f"P{len(parts)+1}"
    part = tag(parts, "score-part", id=name)
    tag(part, "part-name", "Bass" if gp6 else "Бас")
    inst = name+"-I1"
    tag(tag(part, "score-instrument", id=inst), "instrument-name", "Electric Bass")
    midi = tag(part, "midi-instrument", id=inst)
    tag(midi, "midi-channel", 15)
    tag(midi, "midi-program", 34)
    tag(midi, "volume", 85)
    body = tag(root, "part", id=name)
    notes = bass["notes"]
    index = 0
    for j, bar in enumerate(grid["bars"]):
        measure = tag(body, "measure", number=str(j+1))
        if bar["pickup"]:
            measure.set("implicit", "yes")
        if not j:
            attributes(measure, dict(tuning=bass["tuning"], capo=0), grid)
        start = index
        end = bar["tick"]+bar["ticks"]
        while index < len(notes) and notes[index]["tick"] < end:
            index += 1
        write_voice(measure, bar, notes[start:index], 1, vocal_chunks)
        if index and notes[index-1]["tick"]+notes[index-1]["ticks"] > end:
            index -= 1


def write_vocals(root, parts, grid, notes):
    name = f"P{len(parts)+1}"
    part = tag(parts, "score-part", id=name)
    tag(part, "part-name", "Вокал")
    guitar_sound(part, name+"-I1", 16)
    body = tag(root, "part", id=name)
    # Choose the staff requiring fewer ledger lines, without transposition.
    def cost(low, high):
        return sum(n["ticks"]*max(low-n["midi"], n["midi"]-high, 0) for n in notes)
    sign = "F" if cost(41, 59) < cost(62, 79) else "G"
    index = 0
    for j, bar in enumerate(grid["bars"]):
        measure = staff_measure(body, j, bar, grid, sign)
        start = index
        end = bar["tick"]+bar["ticks"]
        while index < len(notes) and notes[index]["tick"] < end:
            index += 1
        write_voice(measure, bar, notes[start:index], 1, vocal_chunks)
        if index and notes[index-1]["tick"]+notes[index-1]["ticks"] > end:
            index -= 1


def staff_measure(body, j, bar, grid, sign):
    measure = tag(body, "measure", number=str(j+1))
    if bar["pickup"]:
        measure.set("implicit", "yes")
    if not j:
        attrs = tag(measure, "attributes")
        tag(attrs, "divisions", PPQ)
        time = tag(attrs, "time")
        tag(time, "beats", grid["meter"][0])
        tag(time, "beat-type", grid["meter"][1])
        clef = tag(attrs, "clef")
        tag(clef, "sign", sign)
        tag(clef, "line", 4 if sign == "F" else 2)
    return measure


def drum_offsets(bars, hits, tempos=None):
    """Translate measured seconds onto the actual exported tempo map."""
    if not bars or "beats" not in bars[0]:
        return [0] * len(hits)
    times = [float(bars[0]["beats"][0])]
    for i, bar in enumerate(bars):
        # Direct already stores the integer-BPM playback axis. Other score
        # exports round the tempo separately and can drift from measured beats.
        if tempos:
            times.append(times[-1] + 60 * bar["ticks"] / (PPQ * tempos[i]))
        else:
            times.append(float(bar["beats"][-1]))

    offsets = []
    for hit in hits:
        start = hit.get("start")
        if start is None or not isfinite(start):
            offsets.append(0)
            continue
        t = min(times[-1], max(times[0], start))
        i = min(len(bars)-1, bisect_right(times, t)-1)
        span = times[i+1] - times[i]
        if span <= 0:
            offsets.append(0)
            continue
        played = bars[i]["tick"] + round((t-times[i]) * bars[i]["ticks"] / span)
        offsets.append(int(played - hit["tick"]))
    return offsets


def prepare_gp6_drums(root):
    """Convert FreeTune kit definitions, including existing standard exports, exactly once."""
    from drum_score import DESKTOP_KIT

    # GP6 reads raw GM numbers and exports acoustic kick as 35. Standard
    # MusicXML's 39 for snare would create a separate Hand Clap track.
    keys = {sample: midi for sample, midi, _ in DESKTOP_KIT}
    keys["kick"] = 35
    for part in root.findall("part-list/score-part"):
        instruments = {s.get("id"): s for s in part.findall("score-instrument")}
        samples = {i: s.findtext("instrument-name") for i, s in instruments.items()}
        channels = [m for m in part.findall("midi-instrument")
                    if m.findtext("midi-channel") == "10" and m.find("midi-unpitched") is not None]
        if not channels or not all(samples.get(m.get("id")) in keys for m in channels):
            continue
        body = next(p for p in root.findall("part") if p.get("id") == part.get("id"))
        snare = next((m.get("id") for m in channels if samples[m.get("id")] == "snare"), None)
        for channel in channels:
            ident = channel.get("id")
            sample = samples[ident]
            if sample == "snareSoft" and snare:
                part.remove(instruments[ident])
                part.remove(channel)
            else:
                channel.find("midi-unpitched").text = str(keys[sample])
        for note in body.iter("note"):
            instrument = note.find("instrument")
            if instrument is None or samples.get(instrument.get("id")) != "snareSoft":
                continue
            if snare:
                instrument.set("id", snare)
            note.find("unpitched/display-step").text = "C"
            note.find("unpitched/display-octave").text = "5"
            head = note.find("notehead")
            if head is None:
                head = ET.Element("notehead")
                index = next((i for i, child in enumerate(note)
                              if child.tag in ("staff", "beam", "notations", "play")), len(note))
                note.insert(index, head)
            head.text = "normal"
            head.set("parentheses", "yes")


def write_drums(root, parts, grid, hits, gp6, *, tempos=None):
    from drum_score import KIT, TOMS
    kit = KIT + TOMS if any(h["lane"] >= len(KIT) for h in hits) else KIT
    name = f"P{len(parts)+1}"
    part = tag(parts, "score-part", id=name)
    tag(part, "part-name", "Ударные")
    ids = [f"{name}-I{i+1}" for i in range(len(kit))]
    for inst, (sample, _, _) in zip(ids, kit):
        tag(tag(part, "score-instrument", id=inst), "instrument-name", sample)
    for inst, (_, midi, _) in zip(ids, kit):
        channel = tag(part, "midi-instrument", id=inst)
        tag(channel, "midi-channel", 10)
        tag(channel, "midi-unpitched", midi+1)
        tag(channel, "volume", 100)
    body = tag(root, "part", id=name)
    offsets = drum_offsets(grid["bars"], hits, tempos)
    index = 0
    for j, bar in enumerate(grid["bars"]):
        measure = staff_measure(body, j, bar, grid, "percussion")
        cursor = bar["tick"]
        end = cursor+bar["ticks"]
        while index < len(hits) and hits[index]["tick"] < end:
            tick = hits[index]["tick"]
            for at, size, value in chunks(cursor, tick):
                write_note(measure, at, size, value, 1)
            first = index
            while index < len(hits) and hits[index]["tick"] == tick:
                index += 1
            limit = min(end, hits[index]["tick"]) if index < len(hits) else end
            if any(h.get("chokeMs") for h in hits[first:index]):
                direction = tag(measure, "direction", placement="above")
                tag(tag(direction, "direction-type"), "words", "Choke")
            _, size, value = next(chunks(tick, limit))
            for k in range(first, index):
                lane = hits[k]["lane"]
                position = "C5" if kit[lane][0] == "snareSoft" else kit[lane][2]
                drum = ids[lane], position, hits[k]["velocity"], kit[lane][0]
                note = write_note(measure, tick, size, value, 1, chord=k > first, drum=drum)
                if offsets[k]:
                    # Shift both endpoints, preserving the written note and
                    # its sounding length even for a late, very short stroke.
                    note.set("attack", str(offsets[k]))
                    note.set("release", str(offsets[k]))
            cursor = tick+size
        for at, size, value in chunks(cursor, end):
            write_note(measure, at, size, value, 1)
    if gp6:
        prepare_gp6_drums(root)


def playback_tempos(bars):
    """Keep integer BPM exports aligned to measured barlines after rounding."""
    elapsed = 0.
    origin = bars[0]["beats"][0]
    for bar in bars:
        target = bar["beats"][-1]-origin
        quarters = bar["ticks"]/PPQ
        remaining = target-elapsed
        bpm = bar["bpm"]
        if remaining > 0 and abs(60*quarters/remaining-bpm) <= 2:
            bpm = max(1, round(60*quarters/remaining))
        elapsed += 60*quarters/bpm
        yield bpm


def musicxml(score, title="FreeTune", *, gp6=True):
    grid = score["clock"]
    if not grid or score["ppq"] != PPQ:
        raise ValueError("MusicXML requires the FreeTune metrical clock")
    root = ET.Element("score-partwise", version="2.0")
    tag(root, "movement-title", title)
    parts = tag(root, "part-list")
    tempos = list(playback_tempos(grid["bars"])) if score["tracks"] else []
    for i, track in enumerate(score["tracks"], 1):
        name = f"P{i}"
        part = tag(parts, "score-part", id=name)
        tag(part, "part-name", f"Гитара {i}")
        tag(part, "part-abbreviation", f"Gtr {i}")
        guitar_sound(part, name+"-I1", i if i < 10 else i+1, track.get("mixerVolume", 85))
        body = tag(root, "part", id=name)
        voices = assign_voices(track["notes"])
        tempo = None
        for j, (bar, row) in enumerate(zip(grid["bars"], track["bars"], strict=True)):
            measure = tag(body, "measure", number=str(j+1))
            if bar["pickup"]:
                measure.set("implicit", "yes")
            if not j:
                attributes(measure, track["setup"], grid)
            if i == 1 and tempo != tempos[j]:
                tempo = tempos[j]
                direction = tag(measure, "direction")
                metronome = tag(tag(direction, "direction-type"), "metronome")
                tag(metronome, "beat-unit", "quarter")
                tag(metronome, "per-minute", tempo)
                tag(direction, "sound", tempo=str(tempo))
            indices = sorted({n["id"] for n in row["notes"]})
            for voice in sorted({1} | {voices[idx] for idx in indices}):
                if voice != 1:
                    tag(tag(measure, "backup"), "duration", bar["ticks"])
                events = [track["notes"][idx] for idx in indices if voices[idx] == voice]
                write_voice(measure, bar, events, voice)
            # An isolated scratch carries rhythm, with no reliable pitch or string.
            scratches = [
                {"tick": tick, "ticks": grid["pulseTicks"]//4, "techniques": ["deadNote"]}
                for tick in track.get("deadStrokes", ())
                if bar["tick"] <= tick < bar["tick"] + bar["ticks"]
            ]
            if scratches:
                free = {2, 3, 4} - {voices[idx] for idx in indices}
                if free:
                    tag(tag(measure, "backup"), "duration", bar["ticks"])
                    write_voice(measure, bar, scratches, min(free))
                else:
                    for hit in scratches:
                        mark = tag(measure, "direction", placement="above")
                        tag(tag(mark, "direction-type"), "words", "×")
                        tag(mark, "offset", hit["tick"]-bar["tick"]-bar["ticks"])
    if score.get("drums"):
        write_drums(root, parts, grid, score["drums"], gp6, tempos=tempos)
    if score.get("vocals"):
        write_vocals(root, parts, grid, score["vocals"])
    ET.indent(root)
    return HEADER+ET.tostring(root, encoding="utf-8")
