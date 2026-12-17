"""Map verified attacks to a common clock, preserving the acoustic timeline."""
import bisect
from collections import defaultdict
import math

import numpy as np

from fretboard import RATE, group, stroke_transient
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


def sweep_direction(attack):
    # Multiple strings often peak on the same analysis frame. Their order
    # in the pitch detector is not the direction of the player's hand.
    if len(attack) < 3:
        return None
    moves = {a["string"] > b["string"] for i, a in enumerate(attack)
             for b in attack[i+1:] if a["start"] < b["start"]}
    if len(moves) == 1:
        return "down" if True in moves else "up"
    return None


def playing_groups(notes):
    """Extend an onset only for a continuous sweep across distinct strings."""
    groups = group(notes)
    result = []
    for i, part in enumerate(groups):
        if result:
            prev = result[-1]
            spread = part[-1]["start"]-prev[0]["start"]
            gap = part[0]["start"]-prev[-1]["start"]
            if spread <= .085:
                joined = prev+part
                # A continuous fast picking run has no break after the sweep.
                pause = i+1 == len(groups) or groups[i+1][0]["start"]-part[-1]["start"] > .045
                distinct = len({n["string"] for n in joined}) == len(joined)
                sweep = sweep_direction(joined)
                # A soft outer string can peak late. Bridge a longer
                # gap only if another tight strike confirms this grip.
                confirmed = False
                if pause and distinct and len(joined) >= 3 and (not sweep or gap > .036):
                    shape = {(n["string"], n["midi"]) for n in joined}
                    confirmed = any(
                        .10 < abs(g[0]["start"]-prev[0]["start"]) < 1.6 and
                        shape <= {(n["string"], n["midi"]) for n in g}
                        for g in groups[max(0, i-8):i+9])
                    if gap > .065:
                        # An unusually late string needs both a matching
                        # grip and a slower local rhythm on either side.
                        confirmed = (confirmed and len(prev) >= 2 and len(part) == 1
                                     and i >= 2 and i+1 < len(groups)
                                     and prev[0]["start"]-groups[i-2][0]["start"] > 2*gap
                                     and groups[i+1][0]["start"]-part[0]["start"] > 2*gap)
                    # Down and up strokes may cover different halves of
                    # a grip. Require several neighbouring chords and
                    # evidence for both sides of the split, not just a
                    # familiar bass. Leave evenly spaced picking alone.
                    if not confirmed and gap <= .055 and max(len(prev), len(part)) >= 2:
                        left = {(n["string"], n["midi"]) for n in prev}
                        right = shape-left
                        near = [g for g in groups[max(0, i-6):i+7]
                                if .12 < abs(g[0]["start"]-prev[0]["start"]) < 1.5]
                        related = [shape & {(n["string"], n["midi"]) for n in g}
                                   for g in near if len(g) >= 2]
                        confirmed = (len(related) >= max(3, .6*len(near))
                                     and sum(len(s) >= 2 for s in related) >= 2
                                     and any(s & left and s & right for s in related))
                if pause and distinct and ((gap <= .036 and sweep) or confirmed):
                    result[-1] = joined
                    continue
        result.append(part)
    return result


def articulation(audio, notes, *, mobile=False):
    # Mobile exports attack kind and letRing only. The per-note spectra
    # above supply optional desktop hints and never affect either decision.
    if not mobile:
        _technique_hints(audio, notes)
    groups = playing_groups(notes)
    grips = [{(n["string"], n["midi"]) for n in g} for g in groups]
    sweeps = [sweep_direction(g) for g in groups]
    for i, attack in enumerate(groups):
        t = attack[0]["start"]
        sweep = sweeps[i]
        if len(attack) > 1:
            # In repeated strokes the detector can put several strings on
            # one frame. Infer the gesture from nearby sweeps on this grip,
            # without guessing the direction of a simultaneous onset.
            near = [j for j in range(max(0,i-7), min(len(groups),i+8))
                    if i != j and abs(groups[j][0]["start"]-t) < 2.2]
            repeated = sum(bool(sweeps[j]) for j in near
                           if abs(j-i) <= 4 and abs(groups[j][0]["start"]-t) < 1.5
                           and len(grips[i] & grips[j]) >= 2)
            kind = "strum" if sweep or repeated >= 2 else "simultaneous"
            if kind == "simultaneous":
                # The pitch model often assigns several strings the same
                # frame. Look for an ongoing run of swept chords, allowing
                # chord changes and partial strokes without inventing notes.
                chords = [j for j in near if len(groups[j]) >= 2]
                rolling = sum(groups[j][-1]["start"]-groups[j][0]["start"] >= .01
                              for j in chords)
                # Don't count the tail of an earlier stroke as evidence
                # against a run of chords, or label it as a new stroke.
                separated = not i or t-groups[i-1][0]["start"] >= .09
                attacks = sum(j == 0 or groups[j][0]["start"]-groups[j-1][0]["start"] >= .09
                              for j in near)
                if (separated and len(chords) >= max(2, .5*attacks) and rolling >= 2
                        and any(len(groups[j]) >= 3 for j in chords)
                        and stroke_transient(audio, np.mean([n["start"] for n in attack]))):
                    kind = "strum"
        else:
            nearby = groups[max(0,i-2):i+3]
            fingers = [g[0]["string"] for g in nearby if len(g)==1 and abs(g[0]["start"]-t)<.7]
            kind = "arpeggio" if len(set(fingers)) >= 3 else "single"
        for n in attack:
            n["kind"] = kind
            if sweep:
                n["direction"] = sweep
            if i+1 < len(groups) and n["end"] > groups[i+1][0]["start"]+.08:
                n["techniques"].append("letRing")


def chunks(start, end):
    while start < end:
        length = max(v for v in VALUES if v <= end-start and end-start-v != 10)
        yield start, length, VALUES[length]
        start += length


def stroke_length(attacks, j, tick):
    """One written gesture for a run of chords, including partial strokes."""
    if j+1 >= len(attacks):
        return None
    pos, attack = attacks[j]
    gap = attacks[j+1][0]-pos
    if len(attack) < 2 or not 60 <= gap <= PPQ:
        return None
    near = [g for at, g in attacks[max(0, j-4):j+5] if abs(at-pos) <= 2*PPQ]
    chords = [g for g in near if len(g) >= 2]
    if (len(chords) < max(3, .55*len(near)) or
            sum(any(n["kind"] == "strum" for n in g) for g in chords) < 2):
        return None
    # A brush across just the treble strings can leave the bass ringing.
    # Keep the actual releases in the acoustic data. A brief damped chord
    # or a pause before the next hit must still leave a written rest.
    lengths = [tick(n["end"])-tick(n["start"]) for n in attack]
    if max(lengths) < .55*gap:
        return min((v for v in VALUES if v%20 == 0 and v < gap),
                   key=lambda v: abs(v-max(lengths)))
    return gap


def bar_consensus(by_bar, ticks):
    """Find repeated strumming rhythms without comparing chord pitches."""
    profiles = {}
    for i, batch in by_bar.items():
        strong = [v-ticks[i] for v, g in batch if len(g) >= 2]
        if len(strong) >= 3 and len(strong) >= .25*len(batch):
            profiles[i] = np.array(strong)
    peers = {}
    for i, profile in profiles.items():
        matches = []
        for j in range(max(0, i-8), i+9):
            if (j == i or j not in profiles or
                    ticks[j+1]-ticks[j] != ticks[i+1]-ticks[i]):
                continue
            distances = abs(profile[:, None]-profiles[j])
            # Count distinct matches in both directions, tolerating a roll.
            overlap = min(np.sum(distances.min(axis=0) < 50),
                          np.sum(distances.min(axis=1) < 50))
            if overlap >= max(3, .65*min(len(profile), len(profiles[j]))):
                matches.append(j)
        if (len(matches) >= 3 and
                sum(len(profiles[j]) >= 4 for j in matches) >= 3):
            peers[i] = [np.array([v-ticks[j] for v, _ in by_bar[j]]) for j in matches]
    return peers


def weak_tail(audio, note):
    """Require a weak change in the spectrum as well as a weak pitch onset."""
    if (note["onset"] >= .7 or note["strength"] >= .72 or note.get("phaseReset")
            or note.get("independentPartials") or stroke_transient(audio, note["start"])):
        return False
    center = round(note["start"]*RATE)
    if center < 2400 or center+2400 > len(audio):
        return False
    windows = np.lib.stride_tricks.sliding_window_view(audio[center-2400:center+2400], 512)[::64]
    spectrum = abs(np.fft.rfft(windows*np.hanning(512)))
    flux = np.maximum(0, spectrum[3:]-spectrum[:-3]).sum(axis=1)
    return flux[12:-12].max() < .36*spectrum.sum(axis=1).mean()


def notate(notes, grid, audio=None):
    bars = grid["bars"]
    times = [b["beats"][0] for b in bars]+[bars[-1]["beats"][-1]]
    ticks = [b["tick"] for b in bars]+[bars[-1]["tick"]+bars[-1]["ticks"]]
    beats = np.asarray([s for b in bars for s in b["beats"][:-1]]+[times[-1]])
    beat_ticks = np.arange(len(beats), dtype=float)*grid["pulseTicks"]
    def tick(time):
        return float(np.interp(time, beats, beat_ticks))
    by_bar = defaultdict(list)
    for attack in playing_groups(notes):
        t = np.mean([e["start"] for e in attack])
        by_bar[max(0,bisect.bisect_right(times,t)-1)].append((tick(t), attack))
    peers = bar_consensus(by_bar, ticks)
    attacks = []
    removed = set()
    for i, batch in by_bar.items():
        patterns = peers.get(i, [])
        if patterns:
            # A rolled chord can itself bias the subdivision search toward
            # double time. Resolve supported sweeps before scoring the grid.
            merged = []
            for raw, attack in batch:
                if merged:
                    last, previous = merged[-1]
                    center = (raw+last)/2-ticks[i]
                    if (attack[-1]["start"]-previous[0]["start"] <= .105
                            and len(previous)+len(attack) >= 3
                            and {n["string"] for n in previous}.isdisjoint(n["string"] for n in attack)
                            and sum(abs(p-center).min() < 45 for p in patterns) > len(patterns)/2
                            and not any(np.count_nonzero(abs(p-center) < 75) > 1 for p in patterns)):
                        joined = previous+attack
                        merged[-1] = (tick(np.mean([n["start"] for n in joined])), joined)
                        continue
                merged.append((raw, attack))
            batch = merged
        if patterns and audio is not None:
            for j, (raw, group) in enumerate(batch):
                if not j or len(group) != 1:
                    continue
                note = group[0]
                if any(abs(p-(raw-ticks[i])).min() < 60 for p in patterns):
                    continue
                # Only reject isolated remnants of the current grip.
                if (any(n["midi"] == note["midi"] for v, g in batch[max(0,j-3):j]
                        if len(g) > 1 and abs(v-raw) < PPQ for n in g)
                        and weak_tail(audio, note)):
                    removed.add(id(note))
            batch = [(v, g) for v, g in batch if id(g[0]) not in removed]
        # Select subdivision by the error over the whole phrase. Prefer the
        # simplest adequate pulse and penalize merging distinct re-plucks.
        # Strummed strings can span multiple onset frames. Weight attacks
        # together when inferring the subdivision in dense passages.
        dense = sum(len(g) > 1 for _,g in batch) >= .35*len(batch) and len(batch) >= 5

        def cost(step, use_peers=False):
            positions = [round(v/step)*step for v, _ in batch]
            loss = sum(min(80, abs(p-v)) for p,(v,_) in zip(positions,batch))
            # A single rolled chord must not switch the entire bar to
            # triplets. Charge collisions on the same scale as timing error.
            collisions = len(batch)-len(set(positions))
            if use_peers:
                # Nearby equivalent bars vote on the subdivision. A genuine
                # change in feel can still win through the local error term.
                errors = [np.minimum(80, abs(p-np.rint(p/step)*step)).mean() for p in patterns]
                loss += len(batch)*(np.median(errors)+7*math.log2(240/step))
            if dense:
                return (loss+35*collisions)/len(batch)+10*math.log2(240/step)
            return (loss+80*collisions)/len(batch)+6*math.log2(240/step)
        choices = (240,160,120,80,60)
        step = min(choices, key=cost)
        if patterns:
            candidate = min(choices, key=lambda s: cost(s, True))
            if candidate != step:
                # Demand better physical alignment or a clear gain in
                # recurring chord positions. Ignore isolated ghost strings
                # when counting votes on a change of subdivision.
                def agreement(s):
                    aligned = repeated = 0
                    for v, g in batch:
                        quantized = round(v/s)*s
                        drift = abs(np.interp(quantized, beat_ticks, beats)-
                                    np.interp(v, beat_ticks, beats))
                        if drift <= .05:
                            aligned += 1
                        if len(g) > 1 and drift <= .1:
                            support = sum(abs(p-(quantized-ticks[i])).min() < 35
                                          for p in patterns)
                            if support >= .6*len(patterns):
                                repeated += 1
                    return aligned, repeated
                fit, votes = agreement(candidate)
                old_fit, old_votes = agreement(step)
                if (fit > old_fit and votes >= old_votes or
                        votes >= old_votes+2 and fit >= old_fit-(votes-old_votes)):
                    step = candidate
        for index, (raw, attack) in enumerate(batch):
            pos = max(0, min(ticks[-1]-60, round(raw/step)*step))
            if attacks and pos <= attacks[-1][0]:
                last, previous = attacks[-1]
                if (pos == last and attack[-1]["start"]-previous[0]["start"] <= .085
                        and {n["string"] for n in previous}.isdisjoint(
                            n["string"] for n in attack)):
                    previous.extend(attack)
                    continue
                # Resolve a collision on the finer lattice relative to the
                # clock, not relative to a previously rounded attack. Allow
                # the first pick to move earlier within its own bar too.
                limit = (round(batch[index+1][0]/step)*step if index+1 < len(batch)
                         else ticks[i+1])
                if index and last >= ticks[i]:
                    first = tick(np.mean([e["start"] for e in previous]))
                    lower = max(ticks[i], attacks[-2][0]+20 if len(attacks)>1 else 0)
                    last = max(lower, min(last, round(first/20)*20))
                    attacks[-1] = (last, previous)
                pos = max(last+20, min(limit-20, round(raw/20)*20))
            if pos >= ticks[-1]:
                raise ValueError("Attacks exceed the estimated clock")
            attacks.append((pos, attack))
    if removed:
        notes[:] = [n for n in notes if id(n) not in removed]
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
    # Freeze the evidence before assigning partial strokes. A newly
    # labelled chord must not propagate strumming into a picking passage.
    lengths = [stroke_length(attacks, j, tick) for j in range(len(attacks))]
    next_string = {}
    for j in reversed(range(len(attacks))):
        pos, attack = attacks[j]
        gap = attacks[j+1][0]-pos if j+1 < len(attacks) else None
        common_length = lengths[j]
        # A succession of grips is written as strokes. The acoustic release
        # of each string is retained separately, including independent pedals.
        stroke = (gap and 60 <= gap <= PPQ and
                  (any(n["kind"] == "strum" for n in attack) or
                   (len(attack) >= 3 and
                    sum(len(g) >= 3 for _, g in attacks[max(0,j-3):j+4]) >= 3)))
        for n in attack:
            hard = next_string.get(n["string"],ticks[-1])-pos
            next_string[n["string"]] = pos
            sounding = tick(n["end"])-tick(n["start"])
            # A ringing arpeggio has short written steps. A held independent
            # voice may continue through the next attack, including a barline.
            target = sounding
            if gap and gap <= 480 and (n["kind"] == "arpeggio" or .58*gap <= sounding <= 1.35*gap):
                target = gap
            if stroke and .4*gap <= sounding <= 2*gap:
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
            if common_length is not None:
                length = min(hard, common_length)
                n["kind"] = "strum"
            n.update(tick=pos, ticks=length, physicalSeconds=n["end"]-n["start"])
    return written_bars(notes, bars)


def written_bars(notes, bars):
    """Rebuild ties, rests and chord labels without requantizing attacks."""
    ticks = [b["tick"] for b in bars]+[bars[-1]["tick"]+bars[-1]["ticks"]]
    rows = [dict(notes=[], rests=[], chords=[]) for _ in bars]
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
