"""Score written bar membership and quarter positions on a frozen timeline.

Evaluation only: GP metadata never enters recognition. Use the same global
one-to-one onset assignments as compare_frozen_score; do not rematch notes to
make their position agree. GP ticks also handle tempo changes inside a bar.
"""
import argparse
import bisect
import collections
import hashlib
import json
from pathlib import Path

from compare_frozen_score import assignments, events, score
from score_metrics import match


def gp_positions(reference, metadata, tracks):
    pending = collections.defaultdict(list)
    for index in tracks:
        for staff in metadata["tracks"][index]["staves"]:
            for bar in staff["bars"]:
                for voice in bar["voices"]:
                    for beat in voice:
                        for note in beat["notes"]:
                            if note["tie"]:
                                continue
                            key = (bar["index"], note["midi"], note["string"] - 1, note["fret"])
                            pending[key].append(beat["tick"] / 960)
    queues = {key: collections.deque(sorted(values)) for key, values in pending.items()}
    result = {}
    for row in sorted(reference["notes"], key=lambda n: n[0]):
        key = (row[4], row[2], row[5], row[6])
        if key not in queues or not queues[key]:
            raise ValueError("GP metadata does not match the frozen reference")
        result[id(row)] = queues[key].popleft()
    if any(queues.values()):
        raise ValueError("GP track selection contains attacks outside the frozen reference")
    return result


def correct_positions(reference, metadata, written, duration, positions):
    predicted = events(written, duration, False)
    pairs = assignments(reference["notes"], predicted)
    clocks = []
    ref_bars = [[t, t, 0, i] for i, t in enumerate(reference["bars"])]
    for track in [written, *written.get("tracks", [])]:
        grid = track.get("grid", [])
        if not grid or track.get("unmetered", written.get("unmetered")):
            clocks.append(None)
            continue
        origin = grid[0]["beats"][0]
        scale = track.get("sourceTempo", track["tempo"]) / written["tempo"]
        times = [[origin + (t - origin) * scale for t in b["beats"]] for b in grid]
        candidate_bars = [[b[0], b[0], 0, i] for i, b in enumerate(times)]
        linked = {p[3]: r[3] for r, p in match(ref_bars, candidate_bars, .07)}
        clocks.append((grid, times, linked))
    correct = set()
    for row in reference["notes"]:
        note = pairs.get(id(row))
        if note is None or clocks[note[6]] is None:
            continue
        grid, times, linked = clocks[note[6]]
        index = bisect.bisect_right([b[0] for b in times], note[0] + 1e-8) - 1
        if index < 0 or linked.get(index) != row[4]:
            continue
        expected, actual = metadata["bars"][row[4]], grid[index]
        if any(actual[k] != expected[k] for k in ["numerator", "denominator"]):
            continue
        beats = times[index]
        beat = min(len(beats) - 2, max(0, bisect.bisect_right(beats, note[0] + 1e-8) - 1))
        quarter = (beat + (note[0] - beats[beat]) / (beats[beat + 1] - beats[beat])) * 4 / actual["denominator"]
        if abs(quarter - positions[id(row)]) <= 1 / 48 + 1e-9:
            correct.add(id(row))
    return correct


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["reference", "alignment", "gp-metadata", "before", "after", "output"]:
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--gp-tracks", type=int, nargs="+", required=True, help="Zero-based evaluation track indices")
    parser.add_argument("--duration", type=float, required=True)
    args = parser.parse_args()
    alignment = json.loads(args.alignment.read_text())
    if hashlib.sha256(args.reference.read_bytes()).hexdigest() != alignment["aligned_reference_sha256"]:
        parser.error("Frozen reference checksum changed")
    reference = json.loads(args.reference.read_text())
    metadata = json.loads(args.gp_metadata.read_text(encoding="utf-8"))
    positions = gp_positions(reference, metadata, args.gp_tracks)
    old = correct_positions(reference, metadata, score(args.before), args.duration, positions)
    new = correct_positions(reference, metadata, score(args.after), args.duration, positions)
    bars = []
    for i in alignment["validated_bar_indices"]:
        ids = {id(r) for r in reference["notes"] if r[4] == i}
        bars.append({"bar": i + 1, "reference": len(ids), "before": len(old & ids),
                     "after": len(new & ids), "lost": len((old - new) & ids)})
    report = {"method": "one-to-one onset 50ms; one-to-one barline 70ms; written position 1/48 quarter; GP meter required",
              "alignment_refitted": False, "gp_tracks": args.gp_tracks, "validated_bars": bars,
              "input_sha256": {k: hashlib.sha256(getattr(args, k).read_bytes()).hexdigest()
                               for k in ["reference", "gp_metadata", "before", "after"]}}
    args.output.write_text(json.dumps(report, indent=2))
    print(json.dumps({k: sum(b[k] for b in bars) for k in ["reference", "before", "after", "lost"]}))


if __name__ == "__main__":
    main()
