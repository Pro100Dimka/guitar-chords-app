"""Measure which nonguitar MIDI attacks coincide with false tab attacks.

This is a diagnostic after scoring, not a recognizer or a causal classifier.
Signatures and tempo changes use the same clock as the frozen guitar labels.
"""

import argparse
import bisect
import collections
import csv
import itertools
import json
from pathlib import Path

import mido

from evaluate import match, prediction, to_music
from slakh_holdout import digest, manifest
from vocal_leakage import unmatched


def instrument(program):
    if 24 <= program <= 31:
        return "guitar"
    if 32 <= program <= 39:
        return "bass"
    if 0 <= program <= 7 or 16 <= program <= 23:
        return "keys"
    return "other"


def parts(path):
    song = mido.MidiFile(path)
    times = {0: 500000}
    events = []
    for lane in song.tracks:
        program = collections.defaultdict(int)
        tick = 0
        for e in lane:
            tick += e.time
            if e.type == "set_tempo":
                times[tick] = e.tempo
            elif e.type == "program_change":
                program[e.channel] = e.program
            elif e.type == "note_on" and e.velocity and e.channel != 9:
                events.append((tick, e.note, instrument(program[e.channel])))
    ticks = sorted(times)
    seconds = [0.0]
    for a, b in itertools.pairwise(ticks):
        seconds.append(
            seconds[-1] + mido.tick2second(b - a, song.ticks_per_beat, times[a])
        )
    groups = collections.defaultdict(list)
    for tick, pitch, group in events:
        k = bisect.bisect_right(ticks, tick) - 1
        t = seconds[k] + mido.tick2second(
            tick - ticks[k], song.ticks_per_beat, times[ticks[k]]
        )
        groups[group].append((t, t, pitch))
    return groups


def counts(guitar, estimates, groups):
    out = unmatched(guitar, estimates)
    overlaps = {key: groups.get(key, []) for key in ("keys", "bass", "other")}
    # The pooled count deduplicates instruments playing in unison. The individual
    # columns are independent probes and must not be added to recover this count.
    overlaps["nonguitar"] = list(itertools.chain.from_iterable(overlaps.values()))
    overlaps["bass_octave"] = [(t, t, p + 12) for t, _, p in overlaps["bass"]]
    overlaps["guitar_octave"] = [(t, t, p + 12) for t, _, p, *_ in guitar]
    return {
        "extra": len(out),
        **{k: sum(1 for _ in match(notes, out, 0.050)) for k, notes in overlaps.items()},
    }


def compare(root, runs):
    for entry in manifest():
        key = entry["id"]
        midi = root / "midi" / f"{key}.mid"
        if digest(midi) != entry["midi_sha256"]:
            raise ValueError(f"MIDI differs from manifest for {key}")
        groups = parts(midi)
        ref = json.loads((root / "references" / f"{key}.json").read_text())["notes"]
        if sorted((t, p) for t, _, p, *_ in ref) != sorted(
            (t, p) for t, _, p in groups["guitar"]
        ):
            raise ValueError(f"Guitar labels and MIDI disagree for {key}")
        for mode in "ABCD":
            folder = runs / mode
            raw = json.loads((folder / "raw" / f"{key}.json").read_text())
            if abs(raw["duration"] - int(entry["samples_at_16000"]) / 16000) > 0.0005:
                raise ValueError(f"Partial run for {key}")
            score = json.loads((folder / "scores" / f"{key}.json").read_text())
            tab = prediction(score["reopened"], raw)
            estimates = to_music(tab, raw["duration"])[0]
            yield dict(id=key, route=mode, **counts(ref, estimates, groups))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for arg in ("holdout", "runs", "output"):
        p.add_argument(arg, type=Path)
    args = p.parse_args()
    rows = list(compare(args.holdout, args.runs))
    with args.output.open("x", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)


if __name__ == "__main__":
    main()
