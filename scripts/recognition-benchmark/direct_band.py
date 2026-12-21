"""Guitar arrangement of the sung line and transcribed percussion."""

import csv

import numpy as np
from band_performance import refine_strokes, unique_hats
from direct_voice import align
from drum_score import detect, envelopes, score_hits
from performance_passes import TUNING, finger, separate_attacks
from pulse import PPQ
from scipy.signal import resample_poly
from score_xml import attributes, write_drums, write_vocals


def percussion(raw):
    audio = resample_poly(raw, 160, 441)
    bands = envelopes(audio)
    frames = raw[: len(raw) // 441 * 441].reshape(-1, 441)
    energy = np.linalg.norm(
        np.fft.rfft(frames * np.hanning(441).astype("f"))[:, 86:165], axis=1
    )
    high = None
    if len(energy) >= 30:
        level = np.convolve(energy, [0.25, 0.5, 0.25], mode="same")
        ref = np.percentile(level, 99.5)
        if ref > 0.04:
            high = level / ref
    return detect(audio, bands), high, bands, audio


def separate_singing(events, lead, vocal_support):
    """Avoid writing a recovered guitar phrase again as singing."""
    if len(lead) < 3 or vocal_support is None or not len(vocal_support):
        return events
    # Only notes found in the vocal stem, confirmed on the guitar bus
    # and actually placed on the fretboard can claim a vocal attack.
    lead = sorted(lead)
    keep = np.ones(len(events), bool)
    held = np.zeros(len(events), bool)
    centers = (np.arange(len(vocal_support)) + 1) * 0.48
    for i, note in enumerate(events):
        start, stop, pitch = note["start"], note["end"], note["midi"]
        near = vocal_support[
            abs(centers - (start + stop) / 2) <= max(0.48, (stop - start) / 2)
        ]
        if not len(near) or near.max() >= 0.5:
            continue
        for a, b, key in lead:
            if abs(pitch - key) not in (0, 12):
                continue
            overlap = min(b, stop) - max(a, start)
            if overlap >= 0.8 * (stop - start):
                held[i] = True
            if overlap < 0.5 * min(b - a, stop - start) or abs(a - start) > 0.08:
                continue
            keep[i] = False
            break
    # One simultaneous unison is common. Require several distinct pitches
    # with matching attacks in the same continuous passage.
    matches = np.flatnonzero(~keep)
    keep[:] = True
    first = 0
    for j in range(1, len(matches) + 1):
        if (
            j < len(matches)
            and events[matches[j]]["start"] - events[matches[j - 1]]["end"] < 2
        ):
            continue
        group = matches[first:j]
        first = j
        if len(group) >= 3 and len({events[k]["midi"] % 12 for k in group}) >= 2:
            keep[group] = False
            # Subdivisions of the same sustained pitch between verified
            # attacks must not reappear as isolated syllables.
            inside = slice(group[0], group[-1] + 1)
            keep[inside] &= ~held[inside]
    return [n for n, retain in zip(events, keep, strict=True) if retain]


def arrange_band(
    analysis, drums, ctx, duration, origin, *, played_lead=(), vocal_support=None
):
    attacks, high, bands, audio = drums
    if attacks:
        origin = min(origin, attacks[0][0])
    origin, (grid, events) = align(analysis, ctx, duration, origin)
    events = separate_singing(events, played_lead, vocal_support)
    finger(events)
    hits = score_hits(attacks, grid, high, bands, audio) if attacks else []
    hits = unique_hats(hits, grid, bands[-1])
    hits = refine_strokes(hits, grid)
    hits = separate_attacks(hits, grid)
    print("Ударов", len(hits))
    return origin, (grid, events, hits)


def sync_notation(axis, plans, events, hits):
    """Agree on simultaneous measured attacks without moving separate picks."""
    from collections import defaultdict
    from itertools import groupby, pairwise

    from metrical_score import DIVISIONS

    guitars = defaultdict(list)
    for plan in plans:
        for beat, (times, _, _) in plan.items():
            for index, time in enumerate(times):
                guitars[round(time, 6)].append((plan, beat, index))

    # Drum hits on one written stem must move together, including cymbals.
    strokes = [list(g) for _, g in groupby(hits, key=lambda h: h["tick"])]
    players = defaultdict(list)
    for i, note in enumerate(events):
        players[round(note["start"], 6)].append((events, i))
    for i, chord in enumerate(strokes):
        shared = {
            round(n["start"], 6) for n in chord if round(n["start"], 6) in guitars
        }
        if len(shared) == 1:
            players[shared.pop()].append((strokes, i))

    def retime(plan, beat, index, target):
        times, points, (count, slots) = plan[beat]
        ticks = [s * (PPQ // count) for s in slots]
        ticks[index] = target - beat * PPQ
        if ticks[0] < 0 or ticks[-1] >= PPQ or any(a >= b for a, b in pairwise(ticks)):
            return None
        for size, _ in DIVISIONS:
            step = PPQ // size
            if all(t % step == 0 for t in ticks):
                return times, points, (size, [t // step for t in ticks])
        return None

    def seconds(tick):
        i, part = divmod(tick, PPQ)
        if i >= len(axis) - 1:
            return axis[-1]
        return axis[i] + (axis[i + 1] - axis[i]) * part / PPQ

    def can_move(track, i, target):
        if track is strokes:
            chord = track[i]
            old = chord[0]["tick"]
            lower = track[i - 1][0]["tick"] if i else -PPQ
            upper = (
                track[i + 1][0]["tick"] if i + 1 < len(track) else (len(axis) - 1) * PPQ
            )
            if min(target - lower, upper - target) < PPQ // 12:
                return False
            return all(
                abs(seconds(target) - n["start"])
                <= abs(seconds(old) - n["start"]) + 0.010
                for n in chord
            )
        note = track[i]
        old = note["tick"]
        end = old + note["ticks"]
        if end - target < PPQ // 12:
            return False
        if i:
            prev = track[i - 1]
            stop = prev["tick"] + prev["ticks"]
            if stop == old:
                if (
                    target - prev["tick"] < PPQ // 12
                    or abs(seconds(target) - prev["end"])
                    > abs(seconds(old) - prev["end"]) + 0.010
                ):
                    return False
            elif target - stop < PPQ // 12:
                return False
        return True

    for t in sorted(guitars.keys() & players.keys()):
        refs = guitars[t]
        ticks = set()
        for plan, beat, j in refs:
            count, slots = plan[beat][2]
            ticks.add(beat * PPQ + slots[j] * (PPQ // count))
        if len(ticks) != 1:
            continue
        guitar = ticks.pop()
        others = [
            (track, i, track[i][0]["tick"] if track is strokes else track[i]["tick"])
            for track, i in players[t]
        ]
        if all(old == guitar for _, _, old in others):
            continue
        options = {guitar, *(old for _, _, old in others)}
        for target in sorted(options, key=lambda tick: (abs(seconds(tick) - t), tick)):
            # Don't invent a new subdivision across a beat or shorten a rest
            # to an interval the MusicXML writer cannot represent.
            if any(
                abs(seconds(target) - t) > abs(seconds(old) - t) + 0.010
                for old in options
            ):
                continue
            if not all(
                old == target or can_move(track, i, target) for track, i, old in others
            ):
                continue
            if target != guitar:
                changes = [retime(*ref, target) for ref in refs]
                if any(change is None for change in changes):
                    continue
                for (plan, beat, _), change in zip(refs, changes, strict=True):
                    plan[beat] = change
            for track, i, old in others:
                if old == target:
                    continue
                if track is strokes:
                    for hit in track[i]:
                        hit["tick"] = target
                else:
                    if i and track[i - 1]["tick"] + track[i - 1]["ticks"] == old:
                        track[i - 1]["ticks"] += target - old
                    track[i]["ticks"] += old - target
                    track[i]["tick"] = target
            break


def append_band(root, grid, events, hits, *, gp6):
    listing = root.find("part-list")
    write_vocals(root, listing, grid, events)
    listing[-1].find("part-name").text = "Vocal Guitar" if gp6 else "Гитара — вокал"
    first = root[-1][0]
    first.remove(first.find("attributes"))
    attributes(first, {"tuning": TUNING, "capo": 0}, grid)
    first.insert(0, first[-1])
    del first[-1]
    write_drums(root, listing, grid, hits, gp6)
    if gp6:
        listing[-1].find("part-name").text = "Drums"


def kit():
    rng = np.random.default_rng(0)
    t = np.arange(16000) / 16000
    noise = rng.normal(size=len(t))
    bright = np.diff(noise, prepend=0)
    kick = np.sin(2 * np.pi * (49 * t - 2 * np.exp(-60 * t))) * np.exp(-16 * t)
    snare = (np.sin(2 * np.pi * 185 * t) + noise) * np.exp(-23 * t)
    return [
        kick,
        snare * 0.42,
        snare * 0.26,
        *[bright * 0.15 * np.exp(-t * d) for d in (65, 10, 4)],
        (bright * 0.12 + 0.18 * np.sin(2 * np.pi * 2270 * t)) * np.exp(-6 * t),
    ]


def timing_report(path, grid, events, hits):
    """Compare the notation clock with measured performance times."""
    beats = np.r_[
        np.concatenate([b["beats"][:-1] for b in grid["bars"]]),
        grid["bars"][-1]["beats"][-1],
    ]
    ticks = np.arange(len(beats)) * PPQ

    with path.open("x", encoding="utf-8-sig", newline="") as file:
        write = csv.writer(file, delimiter=";").writerow
        write(
            [
                "Партия",
                "MIDI",
                "Атака, с",
                "В партитуре, с",
                "Сдвиг, мс",
                "Сдвиг конца, мс",
            ]
        )
        from drum_score import KIT

        for note in [*events, *hits]:
            t = np.interp(note["tick"], ticks, beats)
            release = ""
            if "lane" in note:
                part, pitch, _ = KIT[note["lane"]]
            else:
                part, pitch = "VocalGuitar", note["midi"]
                end = np.interp(note["tick"] + note["ticks"], ticks, beats)
                release = round(1000 * (end - note["end"]), 2)
            write(
                [
                    part,
                    pitch,
                    note["start"],
                    round(t, 5),
                    round(1000 * (t - note["start"]), 2),
                    release,
                ]
            )


def render_band(length, bank, grid, events, hits, *, vocal_audio=None):
    from expression_preview import lead_sustain
    from tabs_preview import RATE

    def sample(seconds):
        return min(length, max(0, round(16000 * seconds)))

    guitar = np.zeros(length, dtype="f")
    for e in events:
        a, b = sample(e["start"]), sample(e["end"])
        pitch, axis, wave = bank[6 - e["string"]]
        j = np.arange(b - a)
        pos = j * (RATE / 16000) * 2 ** ((e["midi"] - pitch) / 12)
        sound = np.interp(pos, axis, wave, right=0)
        if vocal_audio is not None:
            # Use only the amplitude envelope of the sung vowel.
            sound = lead_sustain(sound, vocal_audio[a:b])
        guitar[a:b] += sound * np.minimum(1, (b - a - j) / 160) * e["velocity"] / 127
    yield "VocalGuitar", guitar
    sounds = kit()
    drums = np.zeros(length, dtype="f")
    for h in hits:
        a = sample(h["start"])
        sound = sounds[h["lane"]]
        n = min(length - a, len(sound))
        drums[a : a + n] += sound[:n] * h["velocity"] / 127
    yield "Drums", drums
