"""Offline Direct drum evaluation. Supply drum WAVs with adjacent Groove .mid
or MDB *_subclass.txt annotations. Requires mido for Groove only.
Set PYTHONPATH to scripts/stems and scripts/recognition-benchmark.
"""
import argparse
from collections import Counter
from contextlib import redirect_stdout
import io
from pathlib import Path
from time import perf_counter

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

from direct_band import arrange_band, percussion
from tonal_context import context


# https://magenta.tensorflow.org/datasets/groove#drum-mapping
# https://github.com/CarlSouthall/MDBDrums
GROUPS = {
    "kick": (36, "KD"),
    "snare": (37, 38, 40, "SD", "SDG", "SDB", "SDD", "SDF", "SDNS"),
    "closed": (22, 42, 44, "CHH", "PHH"),
    "open": (26, 46, "OHH"),
    "crash": (49, 52, 55, 57, "CRC", "CHC", "SPC"),
    "ride": (51, 53, 59, "RDC", "RDB"),
    "floorTom": (43, 58, "HFT", "LFT"),
    "midTom": (45, 47, "MHT"),
    "highTom": (48, 50, "HIT"),
}
LABELS = {label: group for group, labels in GROUPS.items() for label in labels}
LANES = ("kick", "snare", "snare", "closed", "open", "crash", "ride",
         "floorTom", "midTom", "highTom")


def annotations(path):
    if path.with_suffix(".mid").exists():
        import mido

        t = 0.
        for message in mido.MidiFile(path.with_suffix(".mid")):
            t += message.time
            if message.type == "note_on" and message.velocity:
                yield t, message.note
    else:
        name = path.stem.removesuffix("_Drum") + "_subclass.txt"
        for line in path.with_name(name).read_text(encoding="utf8").splitlines():
            if line.strip():
                t, label = line.split()
                yield float(t), label


def transcribe(path, *, measured=None):
    audio, rate = sf.read(path, always_2d=True, dtype="float32")
    if audio.shape[1] == 1:
        audio = np.repeat(audio, 2, axis=1)
    ctx = context(resample_poly(audio, 16000, rate, axis=0))
    if ctx is None:
        return []
    drums = percussion(resample_poly(audio, 44100, rate, axis=0), include_decay=True)
    origin = drums[0][0][0] if drums[0] else 0.
    with redirect_stdout(io.StringIO()):
        _, (grid, _, hits) = arrange_band((np.empty(0),), drums, ctx, len(audio)/rate, origin,
                                         include_toms=True)
    beats = [t for bar in grid["bars"] for t in bar["beats"][:-1]]
    beats.append(grid["bars"][-1]["beats"][-1])
    times = np.interp([h["tick"] for h in hits], np.arange(len(beats))*grid["pulseTicks"], beats)
    if measured is not None:
        measured.extend((h["start"], LANES[h["lane"]]) for h in hits)
    return [(t, LANES[h["lane"]]) for t, h in zip(times, hits)]


def evaluate(reference, notes, tolerance=.05):
    """Each written hit may match only one attack of the same family."""
    counts = Counter()
    missed = Counter()
    reference = list(reference)
    for _, label in reference:
        if label not in LABELS:
            missed[label] += 1
    for group in GROUPS:
        truth = sorted(((t, label) for t, label in reference if LABELS.get(label) == group),
                       key=lambda item: item[0])
        played = sorted(t for t, name in notes if name == group)
        i = 0
        for t, label in truth:
            while i < len(played) and played[i] < t-tolerance:
                counts[group, "extra"] += 1
                i += 1
            if i < len(played) and played[i] <= t+tolerance:
                counts[group, "hit"] += 1
                i += 1
            else:
                counts[group, "miss"] += 1
                missed[label] += 1
        counts[group, "extra"] += len(played)-i
    counts["unsupported", "miss"] = sum(label not in LABELS for _, label in reference)
    return counts, missed


def report(counts, groups):
    hit, miss, extra = (sum(counts[group, key] for group in groups)
                        for key in ("hit", "miss", "extra"))
    return f"hit={hit} miss={miss} extra={extra} F1={200*hit/max(1, 2*hit+miss+extra):.2f}"


def rhythm_counts(reference, notes, tolerance=.025):
    """Score distinct stroke times independent of kit labels or unison size."""
    def strokes(times):
        result = []
        for t in sorted(times):
            if not result or t - result[-1] > .025:
                result.append(t)
        return result

    # Even percussion outside the playable kit contributes to the rhythm.
    expected = strokes(t for t, _ in reference)
    played = strokes(t for t, _ in notes)
    i = matched = 0
    for t in expected:
        while i < len(played) and played[i] < t - tolerance:
            i += 1
        if i < len(played) and played[i] <= t + tolerance:
            matched += 1
            i += 1
    return Counter({("rhythm", "hit"): matched, ("rhythm", "miss"): len(expected)-matched,
                    ("rhythm", "extra"): len(played)-matched})


def main(paths, *, timing=False):
    total, missed = Counter(), Counter()
    rhythms = {}
    for path in paths:
        start = perf_counter()
        measured = [] if timing else None
        notes = transcribe(path, measured=measured)
        elapsed = perf_counter()-start
        truth = list(annotations(path))
        counts, errors = evaluate(truth, notes)
        total.update(counts)
        missed.update(errors)
        print(path.name, report(counts, [*GROUPS, "unsupported"]), f"{elapsed:.3f}s", flush=True)
        if timing:
            for ms in (25, 50):
                for name, events in (("measured", measured), ("written", notes)):
                    rhythm = rhythm_counts(truth, events, ms/1000)
                    rhythms.setdefault((ms, name), Counter()).update(rhythm)
                    print(f"rhythm {ms}ms {name}", report(rhythm, ["rhythm"]))
    for (ms, name), counts in rhythms.items():
        print(f"total rhythm {ms}ms {name}", report(counts, ["rhythm"]))
    for group in GROUPS:
        print(group, report(total, [group]))
    print("supported", report(total, GROUPS))
    print("all", report(total, [*GROUPS, "unsupported"]))
    print("misses by source label", missed.most_common())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--timing", action="store_true",
                        help="compare measured and notated rhythms at 25 and 50 ms")
    parser.add_argument("paths", nargs="+", type=Path)
    args = parser.parse_args()
    main(args.paths, timing=args.timing)
