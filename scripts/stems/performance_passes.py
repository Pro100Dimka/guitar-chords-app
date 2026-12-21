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


def align_unisons(hits, axis, beats):
    """Reunite close kit voices quantized separately by the cymbal pass."""
    families = (0, 1, 1, 2, 2, 3, 4)
    previous = []
    for tick, rows in groupby(hits, key=lambda h: h["tick"]):
        current = list(rows)
        pair = previous + current
        times = [h["start"] for h in pair]
        # A flam or a change of hi-hat state needs its own time slot.
        if (
            previous
            and max(times) - min(times) <= 0.025
            and len({families[h["lane"]] for h in pair}) == len(pair)
        ):
            left = previous[0]["tick"]
            a, b = np.interp([left, tick], axis, beats)
            for group, old, new, target in (
                (current, b, a, left),
                (previous, a, b, tick),
            ):
                if all(
                    abs(h["start"] - new) + 0.012 < abs(h["start"] - old)
                    for h in group
                ):
                    for h in group:
                        h["tick"] = target
                    current = []
                    break
        previous = current


def separate_attacks(hits, grid):
    """Recover distinct drum attacks collapsed onto one written subdivision."""
    if not hits:
        return hits
    unit = grid["pulseTicks"]
    bars = grid["bars"]
    beats = np.r_[
        np.concatenate([b["beats"][:-1] for b in bars]), bars[-1]["beats"][-1]
    ]
    axis = np.arange(len(beats)) * unit
    groups = [(k, list(g)) for k, g in groupby(hits, key=lambda h: h["tick"])]
    ternary = {k // unit for k, _ in groups if k % (unit // 8)}
    previous = -unit
    for i, (tick, group) in enumerate(groups):
        following = groups[i + 1][0] if i + 1 < len(groups) else int(axis[-1])
        ordered = sorted(group, key=lambda h: h["start"])
        if ordered[-1]["start"] - ordered[0]["start"] >= 0.05:
            starts = np.array([h["start"] for h in ordered])
            gap = np.diff(starts)
            cut = int(gap.argmax()) + 1
            if gap[cut - 1] >= 0.05:
                written = np.interp(tick, axis, beats)
                positions = []
                for cluster in (starts[:cut], starts[cut:]):
                    raw = np.interp(np.median(cluster), beats, axis)
                    step = unit // (6 if int(raw // unit) in ternary else 8)
                    target = round(raw / step) * step
                    # Keep a loose unison together. Only relocate a cluster
                    # when every member is closer to the new grid point.
                    moved = np.interp(target, axis, beats)
                    if not np.all(
                        abs(cluster - moved) + 0.012 < abs(cluster - written)
                    ):
                        target = tick
                    positions.append(target)
                left, right = positions
                space = unit // 8
                if (
                    left >= 0
                    and previous + space <= left <= right - space
                    and right + space <= following
                ):
                    for j, h in enumerate(ordered):
                        h["tick"] = left if j < cut else right
        previous = max(h["tick"] for h in group)
    hits.sort(key=lambda h: h["tick"])
    align_unisons(hits, axis, beats)
    hits.sort(key=lambda h: (h["tick"], h["lane"]))
    return durations(hits, unit, int(axis[-1]))


def join_single_lines(parts, wave, protected=()):
    """Resolve a staff change inside an unaccompanied phrase from the audio."""

    events = sorted((n[0], i, n) for i, part in enumerate(parts) for n in part)
    runs = []
    run = []
    ringing = -1
    for t, rows in groupby(events, key=lambda row: row[0]):
        group = list(rows)
        isolated = len(group) == 1 and ringing <= t + 0.01
        ringing = max(ringing, *(n[1] for _, _, n in group))
        _, _, note = group[0]
        if not isolated:
            if run and run[-1][2][1] > t + 0.01:
                run.pop()
            run = []
            continue
        if not run or t - run[-1][0] > 0.45 or abs(note[2] - run[-1][2][2]) > 5:
            run = []
            runs.append(run)
        run.append(group[0])

    reserved = {(n[0], n[2]) for n in protected}
    routing = {}
    for run in runs:
        if len(run) < 4 or len({i for _, i, _ in run}) == 1:
            continue
        if any((t, n[2]) in reserved for t, _, n in run):
            continue
        votes = set()
        for t, _, (_, end, p, _) in run:
            k = round(t * 16000)
            stop = min(k + 1920, round(end * 16000))
            # Avoid stacking full-length stems for the mobile decoder.
            clip = np.column_stack([x[k:stop] for x in wave]) if isinstance(wave, tuple) else wave[k:stop]
            if len(clip) < 1120:
                break
            # Silence and leakage must not count as evidence for the backing.
            z = abs(np.fft.rfft(clip * np.hanning(len(clip))[:, None], 4096, axis=0))
            b = 440 * 2 ** ((p - 69) / 12) * 4096 / 16000
            bins = np.rint(b * np.arange(1, 4)).astype(int)
            power = np.linalg.norm(
                z[(bins[:, None] + np.arange(-2, 3)).clip(0, len(z) - 1)].max(1), axis=0
            )
            if power.max() <= 0.35 * z.max() or power.min() > 0.25 * power.max():
                break
            votes.add(int(power.argmax()))
            if len(votes) > 1:
                break
        else:
            role = votes.pop()
            if min(n[2] for _, _, n in run) >= min(40, min(n[2] for n in parts[role])):
                routing.update((t, role) for t, _, _ in run)
    if not routing:
        return parts
    result = ([], [])
    for t, i, n in events:
        result[routing.get(t, i)].append(n)
    return result


def route_phrases(tracks, guitars):
    """Move whole monophonic lines only between identically tuned parts."""
    if len(tracks) != 2 or not all(t["notes"] for t in tracks):
        return
    a, b = (t["setup"] for t in tracks)
    if a["capo"] != b["capo"] or tuple(a["tuning"]) != tuple(b["tuning"]):
        return
    notes = [n for t in tracks for n in t["notes"]]
    parts = ([], [])
    for i, n in enumerate(notes):
        parts[int(i >= len(tracks[0]["notes"]))].append((n["start"], n["end"], n["midi"], i))
    moved = join_single_lines(parts, tuple(guitars))
    if moved is not parts and all(moved):
        for t, part in zip(tracks, moved):
            t["notes"] = [notes[i] for _, _, _, i in part]
