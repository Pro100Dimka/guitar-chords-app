"""Map verified attacks to a common clock, preserving the acoustic timeline."""
import bisect
from collections import defaultdict
import math

import numpy as np

from fretboard import RATE, group
from pulse import PPQ

NAMES = "C C# D Eb E F F# G Ab A Bb B".split()
CHORDS = {"": (0,4,7), "m": (0,3,7), "7": (0,4,7,10), "m7": (0,3,7,10),
          "maj7": (0,4,7,11), "dim": (0,3,6), "sus4": (0,5,7),
          "sus2": (0,2,7), "5": (0,7), "add9": (0,2,4,7)}
VALUES = {60:"1/32", 80:"1/16T", 90:"1/32.", 120:"1/16", 160:"1/8T", 180:"1/16.",
          240:"1/8", 320:"1/4T", 360:"1/8.", 480:"1/4", 640:"1/2T", 720:"1/4.",
          960:"1/2", 1440:"1/2.", 1920:"1"}
# A common 1/96 whole-note lattice supports binary and ternary subdivisions.
VALUES.update({20:"1/64T", 30:"1/64", 40:"1/32T"})


def chord(notes):
    pitch = {n["midi"] % 12 for n in notes}
    if len(pitch) < 2:
        return None
    bass = min(n["midi"] for n in notes) % 12
    matches = []
    for root in pitch:
        for suffix, intervals in CHORDS.items():
            shape = {(i+root)%12 for i in intervals}
            if shape <= pitch:
                score = len(shape)-len(pitch-shape)+.25*(root == bass)
                matches.append((score, NAMES[root]+suffix))
    return max(matches)[1] if matches and max(matches)[0] >= 2 else None


_TRAJECTORY_WINDOW = np.hanning(1024)


def trajectory(audio, n):
    # A continuous partial, not a mere change of MIDI number, suggests a bend.
    a = round(n["start"]*RATE)
    b = min(round(n["end"]*RATE), a+RATE)
    if b-a < 2048:
        return []
    f = 440*2**((n["midi"]-69)/12)
    frames = np.lib.stride_tricks.sliding_window_view(audio[a:b], 1024)[::320]
    if len(frames) <= 5:
        return []
    spec = abs(np.fft.rfft(frames*_TRAJECTORY_WINDOW, 4096))
    lo, hi = round(f*.79*4096/RATE), round(f*1.27*4096/RATE)
    peaks = lo+spec[:, lo:hi].argmax(1)
    strong = spec[np.arange(len(spec)),peaks] > .33*spec.max(1)
    if strong.mean() < .8:
        return []
    return 12*np.log2(peaks*RATE/(4096*f))


def _technique_hints(audio, notes):
    prev = {}
    for n in notes:
        old = prev.get(n["string"])
        prev[n["string"]] = n
        techniques = n["techniques"]
        t = n["start"]
        duration = n["end"]-t
        seg = audio[round(t*RATE):round(n["end"]*RATE)]
        if len(seg) >= 400 and duration < .14:
            power = abs(np.fft.rfft(seg*np.hanning(len(seg))))**2
            if power.max() < .08*power.sum():
                techniques.append("deadNote?")
            elif np.mean(seg[-160:]**2) < .12*np.mean(seg[:320]**2):
                techniques.append("palmMute?")
        if old and t-old["end"] < .045 and n["fret"] != old["fret"]:
            delta = n["fret"]-old["fret"]
            if abs(delta) <= 4 and n["onset"] < .56 and n["gain"] < 2.5:
                techniques.append("hammerOn?" if delta > 0 else "pullOff?")
        curve = trajectory(audio, n)
        if len(curve) > 5 and abs(curve[0]) < .4 and np.max(abs(np.diff(curve))) < .85:
            drift = float(np.median(curve[-3:])-np.median(curve[:2]))
            if .85 < drift < 2.65 and not n["fret"] == 0:
                techniques.append("bend?")
            elif abs(drift) >= 1.:
                techniques.append("slide?")


def articulation(audio, notes, *, mobile=False):
    # Mobile exports attack kind and letRing only. The per-note spectra
    # above supply optional desktop hints and never affect either decision.
    if not mobile:
        _technique_hints(audio, notes)
    groups = group(notes)
    for i, attack in enumerate(groups):
        t = attack[0]["start"]
        strings = [n["string"] for n in attack]
        sweep = len(attack) >= 3 and len({n["start"] for n in attack}) >= 3 and (
            strings == sorted(strings) or strings == sorted(strings, reverse=True))
        if len(attack) > 1:
            kind = "strum" if sweep else "simultaneous"
        else:
            nearby = groups[max(0,i-2):i+3]
            fingers = [g[0]["string"] for g in nearby if len(g)==1 and abs(g[0]["start"]-t)<.7]
            kind = "arpeggio" if len(set(fingers)) >= 3 else "single"
        for n in attack:
            n["kind"] = kind
            if sweep:
                n["direction"] = "down" if strings[0] > strings[-1] else "up"
            if i+1 < len(groups) and n["end"] > groups[i+1][0]["start"]+.08:
                n["techniques"].append("letRing")


def chunks(start, end):
    while start < end:
        length = max(v for v in VALUES if v <= end-start and end-start-v != 10)
        yield start, length, VALUES[length]
        start += length


def notate(notes, grid):
    bars = grid["bars"]
    times = [b["beats"][0] for b in bars]+[bars[-1]["beats"][-1]]
    ticks = [b["tick"] for b in bars]+[bars[-1]["tick"]+bars[-1]["ticks"]]
    beats = np.asarray([s for b in bars for s in b["beats"][:-1]]+[times[-1]])
    beat_ticks = np.arange(len(beats), dtype=float)*grid["pulseTicks"]
    def tick(time):
        return float(np.interp(time, beats, beat_ticks))
    rows = [dict(notes=[], rests=[], chords=[]) for _ in bars]
    by_bar = defaultdict(list)
    for attack in group(notes):
        t = np.mean([e["start"] for e in attack])
        by_bar[max(0,bisect.bisect_right(times,t)-1)].append((tick(t), attack))
    attacks = []
    for i, batch in by_bar.items():
        # Select subdivision by the error over the whole phrase. Prefer the
        # simplest adequate pulse and penalize merging distinct re-plucks.
        # Strummed strings can span multiple onset frames. Weight attacks
        # together when inferring the subdivision in dense passages.
        dense = sum(len(g) > 1 for _,g in batch) >= .35*len(batch) and len(batch) >= 5

        def cost(step):
            positions = [round(v/step)*step for v, _ in batch]
            loss = sum(min(80, abs(p-v)) for p,(v,_) in zip(positions,batch))
            # A single rolled chord must not switch the entire bar to
            # triplets. Charge collisions on the same scale as timing error.
            collisions = len(batch)-len(set(positions))
            if dense:
                return (loss+35*collisions)/len(batch)+10*math.log2(240/step)
            return (loss+80*collisions)/len(batch)+6*math.log2(240/step)
        step = min((240,160,120,80,60), key=cost)
        for raw, attack in batch:
            pos = max(0, min(ticks[-1]-60, round(raw/step)*step))
            if attacks and pos <= attacks[-1][0]:
                last, previous = attacks[-1]
                if (pos == last and attack[-1]["start"]-previous[0]["start"] <= .085
                        and {n["string"] for n in previous}.isdisjoint(
                            n["string"] for n in attack)):
                    previous.extend(attack)
                    continue
                pos = last+20
            if pos >= ticks[-1]:
                raise ValueError("Attacks exceed the estimated clock")
            attacks.append((pos, attack))
    # Estimate the written picking step from a whole local run. A missing
    # pick need not double the preceding duration, and a stray simultaneous
    # pitch should not turn every other pluck into a sustained chord.
    steps = []
    for j, (pos, attack) in enumerate(attacks):
        window = attacks[max(0, j-7):j+8]
        gaps = [b[0]-a[0] for a,b in zip(window,window[1:])]
        common = max(sorted(set(gaps)), key=gaps.count) if gaps else 0
        strings = {n["string"] for _,a in window for n in a}
        pitches = {n["midi"] for _,a in window for n in a}
        # A regular figure can move between frets on just two strings.
        two_strings = (len(strings) == 2 and len(pitches) >= 3 and
                       gaps.count(common) >= .85*len(gaps))
        regular = (60 <= common <= 480 and gaps.count(common) >= max(4, len(gaps)*.55)
                   and sum(len(a)==1 for _,a in window) >= .55*len(window)
                   and (len(strings) >= 3 or two_strings))
        steps.append(common if regular else 0)
    next_string = {}
    for j in reversed(range(len(attacks))):
        pos, attack = attacks[j]
        gap = attacks[j+1][0]-pos if j+1 < len(attacks) else None
        for n in attack:
            hard = next_string.get(n["string"],ticks[-1])-pos
            next_string[n["string"]] = pos
            sounding = tick(n["end"])-tick(n["start"])
            # A ringing arpeggio has short written steps. A held independent
            # voice may continue through the next attack, including a barline.
            target = sounding
            if gap and gap <= 480 and (n["kind"] == "arpeggio" or .58*gap <= sounding <= 1.35*gap):
                target = gap
            if steps[j] and len(attack) <= 2 and (gap is None or gap >= steps[j]):
                if len(attack) == 1:
                    n["kind"] = "arpeggio"
                if len(attack) == 1 or n["strength"] == max(e["strength"] for e in attack):
                    target = steps[j]
            values = [v for v in VALUES if v <= hard and v%20 == 0]
            if hard > 1920:
                values.append(min(hard, max(1920, round(target/240)*240)))
            if gap and gap <= hard:
                values.append(gap)
            length = min(values, key=lambda v: abs(v-target)+(.06*v if v%60 else 0))
            n.update(tick=pos, ticks=length, physicalSeconds=n["end"]-n["start"])
    for index, n in enumerate(notes):
        n["id"] = index
        n["pitch"] = NAMES[n["midi"]%12]+str(n["midi"]//12-1)
        start, end = n["tick"], n["tick"]+n["ticks"]
        i = bisect.bisect_right(ticks,start)-1
        while start < end:
            for at, size, value in chunks(start,min(end,ticks[i+1])):
                rows[i]["notes"].append(dict(id=index, at=at-ticks[i], ticks=size, value=value,
                    tieIn=at>n["tick"], tieOut=at+size<end))
            start = ticks[i+1]
            i += 1
    for row, bar in zip(rows, bars):
        cursor = 0
        row["notes"].sort(key=lambda n:n["at"])
        for n in row["notes"]:
            if n["at"] > cursor:
                row["rests"].extend(chunks(cursor,n["at"]))
            cursor = max(cursor,n["at"]+n["ticks"])
        row["rests"].extend(chunks(cursor,bar["ticks"]))
        for at in range(0,bar["ticks"],PPQ*2):
            label = chord([notes[p["id"]] for p in row["notes"] if at<=p["at"]<at+PPQ*2])
            if label:
                row["chords"].append([at,label])
    return rows
