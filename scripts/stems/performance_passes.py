"""CPU-only performance passes shared by Direct and the phone score."""
from itertools import groupby

import numpy as np
from drum_score import durations
from pulse import PPQ
from fretboard import STANDARD as TUNING


def refine_strokes(hits, grid):
    """Tighten notation only when every instrument on a stroke benefits."""
    if not hits:
        return hits
    unit = grid["pulseTicks"]
    bars = grid["bars"]
    beats = np.r_[
        np.concatenate([b["beats"][:-1] for b in bars]), bars[-1]["beats"][-1]
    ]
    axis = np.arange(len(beats)) * unit
    groups = [
        (tick, list(group)) for tick, group in groupby(hits, key=lambda h: h["tick"])
    ]
    triplets = {tick // unit for tick, _ in groups if tick % (unit // 8)}
    boundaries = np.array([b["tick"] for b in bars])
    previous = -unit
    for i, (tick, group) in enumerate(groups):
        starts = [h["start"] for h in group]
        written = float(np.interp(tick, axis, beats))
        following = groups[i + 1][0] if i + 1 < len(groups) else axis[-1]
        if max(abs(t - written) for t in starts) > 0.05:
            raw = float(np.interp(np.median(starts), beats, axis))
            step = unit // (6 if int(raw // unit) in triplets else 8)
            target = round(raw / step) * step
            # Keep bar membership, roll order and simultaneous voices intact.
            if (
                previous + step <= target <= following - step
                and boundaries.searchsorted(target, "right")
                == boundaries.searchsorted(tick, "right")
            ):
                moved = float(np.interp(target, axis, beats))
                if all(abs(t - moved) + 0.012 < abs(t - written) for t in starts):
                    for h in group:
                        h["tick"] = target
                    tick = target
        previous = tick
    return durations(hits, unit, int(axis[-1]))


def unique_hats(hits, grid, top):
    """Keep real rolls, simultaneous drum voices and the closest notation."""
    hats = sorted((h for h in hits if h["lane"] == 3), key=lambda h: h["start"])
    if len(hats) < 2:
        return hits
    bars = grid["bars"]
    beats = [t for bar in bars for t in bar["beats"][:-1]] + [bars[-1]["beats"][-1]]
    unit = grid["pulseTicks"]
    ticks = np.arange(len(beats)) * unit
    written = np.interp([h["tick"] for h in hats], ticks, beats)
    rejected = set()
    first = 0
    for i in range(1, len(hats) + 1):
        if i < len(hats) and hats[i]["start"] - hats[first]["start"] <= 0.025:
            # Two distinct peaks with a valley may be a real double stroke.
            a = max(0, round(hats[i - 1]["start"] * 200))
            b = min(len(top) - 1, round(hats[i]["start"] * 200))
            if b - a < 2 or top[a + 1 : b].min() >= 0.6 * min(top[a], top[b]):
                continue
        if i - first > 1:
            best = min(
                range(first, i),
                key=lambda j: (
                    abs(written[j] - hats[j]["start"]),
                    -hats[j]["velocity"],
                ),
            )
            rejected.update(id(hats[j]) for j in range(first, i) if j != best)
        first = i
    if not rejected:
        return hits
    return durations(
        [h for h in hits if id(h) not in rejected],
        unit,
        bars[-1]["tick"] + bars[-1]["ticks"],
    )


def finger(events):
    first = 0
    for i, n in enumerate(events, 1):
        if i < len(events) and events[i]["tick"] - n["tick"] - n["ticks"] < 2 * PPQ:
            continue
        phrase = events[first:i]
        first = i
        shift = (
            12
            if min(x["midi"] for x in phrase) < 40
            and max(x["midi"] for x in phrase) <= 76
            else 0
        )
        costs = {(0, 0): 0}
        history = []
        for x in phrase:
            p = x["midi"] + shift
            if p < 40:
                p += 12
            x["midi"] = p
            nxt = {}
            links = {}
            for j, base in enumerate(TUNING):
                f = p - base
                if not 0 <= f <= 24:
                    continue
                cost, prev = min(
                    (
                        v + (abs(f - g) if g and f else 0) + 0.6 * abs(j - k)
                        if history
                        else 0,
                        (k, g),
                    )
                    for (k, g), v in costs.items()
                )
                nxt[j, f] = cost + 0.18 * f + max(0, f - 12)
                links[j, f] = prev
            costs = nxt
            history.append(links)
        pos = min(costs, key=costs.get)
        for x, links in zip(reversed(phrase), reversed(history), strict=True):
            x.update(string=6 - pos[0], fret=pos[1])
            pos = links[pos]


def guitar_accents(notes, audio):
    """Direct's measured dynamics, relative to the other attacks of this part."""
    from fretboard import RATE
    groups = [(t, list(g)) for t, g in groupby(notes, key=lambda n: n["start"])]
    if not groups:
        return
    starts = [round(t * RATE) for t, _ in groups]
    levels = np.array([np.std(audio[i:i+1280]) if i < len(audio) else 0 for i in starts])
    for j, (t, group) in enumerate(groups):
        stop = starts[j+1] if j+1 < len(starts) else len(audio)
        clip = audio[starts[j]:min(stop, starts[j]+3200)]
        if len(clip) < 800:
            continue
        third = len(clip)//3
        early = np.mean(clip[:third]**2)
        late = np.mean(clip[-third:]**2)
        if max(n["end"] for n in group)-t < min(.13, .46*(stop-starts[j])/RATE) and late < .35*early:
            mark = "staccato"
        elif levels[j] > 1.45*np.median(levels[max(0,j-6):j+7]):
            mark = "accent"
        else:
            continue
        for note in group:
            note["accent"] = mark
