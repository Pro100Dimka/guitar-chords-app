"""Independent Stage-5 onset/pitch/offset diagnostics, never an inference input.

Run after raw and score predictions are frozen. The authoritative F1 rules come
from evaluate.py; these extra categories are proximity hints, NOT ground-truth
causes of a missed event. All samples, including missed songs, remain counted.
"""
import argparse
import collections
import csv
import json
import math
import statistics
from pathlib import Path

from evaluate import match, reference


def unmatched(rows, paired):
    counts = collections.Counter(map(tuple, paired))
    missing = []
    for row in rows:
        key = tuple(row)
        if counts[key]:
            counts[key] -= 1
        else:
            missing.append(row)
    return missing


def nearby_classification(note, predictions):
    t, _, midi = note
    same = min((abs(t - p[0]) for p in predictions if p[2] == midi),
               default=math.inf)
    if same <= 0.05:
        return "competing_same_pitch"
    if same <= 0.15:
        return "same_pitch_shift_50_to_150ms"
    near = [p[2] - midi for p in predictions if abs(t - p[0]) <= 0.05]
    if any(abs(delta) == 12 for delta in near):
        return "near_octave"
    if any(abs(delta) in (1, 2) for delta in near):
        return "near_semitone"
    return "no_nearby_prediction"


def extra_classification(note, references):
    """Proximity association only; a harmonic neighbor is NOT proof of leakage."""
    t, _, midi = note
    same = min((abs(t - r[0]) for r in references if r[2] == midi),
               default=math.inf)
    if same <= 0.05:
        return "same_pitch_competition"
    if same <= 0.15:
        return "same_pitch_shift_50_to_150ms"
    near = [r[2] - midi for r in references if abs(t - r[0]) <= 0.05]
    if any(delta in (-12, -19, -24, -28) for delta in near):
        return "possible_harmonic_shadow"
    if any(abs(delta) in (1, 2) for delta in near):
        return "nearby_pitch_neighbor"
    return "no_nearby_reference"


def describe(reference_notes, events):
    predicted = sorted(
        (float(note["start"]), float(note["end"]), int(note["midi"]))
        for note in events
    )
    reference_notes = sorted(tuple(row[:3]) for row in reference_notes)
    matches = list(match(reference_notes, predicted, 0.05))
    missed = unmatched(reference_notes, (ref for ref, _ in matches))
    extra = unmatched(predicted, (pred for _, pred in matches))
    counts = collections.Counter(nearby_classification(m, predicted) for m in missed)
    extras = collections.Counter(extra_classification(p, reference_notes) for p in extra)
    offsets = [p[1] - r[1] for r, p in matches]
    early = sum(x < -max(0.05, .2 * (r[1] - r[0]))
                for (r, p), x in zip(matches, offsets))
    late = sum(x > max(0.05, .2 * (r[1] - r[0]))
               for (r, p), x in zip(matches, offsets))
    accepted = collections.Counter(map(tuple, (p for _, p in matches)))
    rise_found = 0
    rise_matched = 0
    for note in events:
        if note.get("onsetRiseEvidence", 0) <= 0:
            continue
        rise_found += 1
        key = (note["start"], note["end"], note["midi"])
        if accepted[key]:
            rise_matched += 1
            accepted[key] -= 1
    return {
        "reference_notes": len(reference_notes),
        "predicted": len(predicted),
        "matches": len(matches),
        "missed": len(missed),
        "extra": len(extra),
        "onset_f1": 2 * len(matches) / max(1, len(reference_notes) + len(predicted)),
        "matched_offset_early": early,
        "matched_offset_late": late,
        "matched_median_abs_offset_ms": round(
            statistics.median(abs(x) for x in offsets) * 1000, 3
        ) if offsets else "",
        "rise_found": rise_found,
        "rise_matched": rise_matched,
        **{key: counts[key] for key in [
            "competing_same_pitch", "same_pitch_shift_50_to_150ms",
            "near_octave", "near_semitone", "no_nearby_prediction"
        ]},
        **{"extra_" + key: extras[key] for key in [
            "same_pitch_competition", "same_pitch_shift_50_to_150ms",
            "possible_harmonic_shadow", "nearby_pitch_neighbor",
            "no_nearby_reference"
        ]}
    }


def read_csv(path):
    with path.open(encoding="utf-8-sig", newline="") as source:
        return {row["id"]: row for row in csv.DictReader(source)}


def write_csv(path, rows):
    if not rows:
        raise ValueError("No diagnostic recordings")
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        out = csv.DictWriter(stream, fieldnames=list(rows[0]))
        out.writeheader()
        out.writerows(rows)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("--output", type=Path, default=Path("paired-event-diagnostics"))
    args = parser.parse_args()

    base = read_csv(args.before / "train.csv")
    new = read_csv(args.after / "train.csv")
    if set(base) != set(new) or not new:
        raise ValueError("Paired recording IDs differ or are missing")
    rows = []
    for key in sorted(new):
        truth = reference(key, "GuitarSet")["notes"]
        for version, folder in (("before", args.before), ("after", args.after)):
            filename = folder / "raw" / (key + ".json")
            if not filename.is_file():
                raise FileNotFoundError(filename)
            raw = json.loads(filename.read_bytes())
            diagnostic = describe(truth, raw.get("noteEvents", []))
            scored = (base if version == "before" else new)[key]
            for counter in ("matches", "missed", "extra"):
                expected = int(scored["native_" + {
                    "matches":"matches", "missed":"missed", "extra":"extra"
                }[counter]])
                if diagnostic[counter] != expected:
                    raise ValueError(f"{key}/{version}: diagnostic and official scorer disagree on {counter}")
            rows.append({
                "id": key, "version": version,
                "take": "accompaniment" if key.endswith("_comp") else "solo",
                **diagnostic
            })
    write_csv(args.output.with_suffix(".csv"), rows)

    lines = [
        "# Stage-5 independent note-event error diagnostics", "",
        "Proximity categories are **diagnostic associations, not proven error causes**. "
        "Same 50 ms exact-MIDI matching as the frozen official scorer; evaluated "
        "after predictions were produced. No reference data entered inference.",
        "",
        "| Group | Version | References | Matched | Missed | Extra | "
        "Median absolute release error, ms | Weak pitch-rise attacks (matched / emitted) |",
        "|---|---|---:|---:|---:|---:|---:|---:|"
    ]
    for group in ("accompaniment", "solo"):
        for version in ("before", "after"):
            batch = [r for r in rows if r["take"] == group and r["version"] == version]
            count = lambda field: sum(int(r[field]) for r in batch)
            medians = [float(r["matched_median_abs_offset_ms"]) for r in batch
                       if r["matched_median_abs_offset_ms"] != ""]
            median = statistics.median(medians) if medians else math.nan
            lines.append(
                f"| {group} | {version} | {count('reference_notes')} | "
                f"{count('matches')} | {count('missed')} | {count('extra')} | "
                f"{median:.1f} | {count('rise_matched')} / {count('rise_found')} |"
            )
    lines += ["", "## Missed-onset proximity breakdown (after, all 24 full takes)", "",
              "| Diagnostic neighbor | Count |", "|---|---:|"]
    for key,label in [
        ("competing_same_pitch", "Same pitch already assigned to another event"),
        ("same_pitch_shift_50_to_150ms", "Same pitch, onset shifted 50–150 ms"),
        ("near_octave", "Near-time octave"),
        ("near_semitone", "Near-time ±1–2 semitones"),
        ("no_nearby_prediction", "No close prediction")
    ]:
        count = sum(int(r[key]) for r in rows if r["version"] == "after")
        lines.append(f"| {label} | {count} |")
    lines += ["", "## Extra-onset proximity breakdown (after, all 24 full takes)", "",
              "| Diagnostic neighbor | Count |", "|---|---:|"]
    for key,label in [
        ("extra_same_pitch_competition", "Same-pitch reference already assigned"),
        ("extra_same_pitch_shift_50_to_150ms", "Same pitch, onset shifted 50–150 ms"),
        ("extra_possible_harmonic_shadow", "Potential +12/+19/+24/+28 semitone harmonic"),
        ("extra_nearby_pitch_neighbor", "Near-time ±1–2-semitone reference"),
        ("extra_no_nearby_reference", "No nearby reference"),
    ]:
        count = sum(int(r[key]) for r in rows if r["version"] == "after")
        lines.append(f"| {label} | {count} |")
    lines += ["", "## Worst F1 by take (after)", "",
              "| Take | Onset F1 | Missed | Extra |",
              "|---|---:|---:|---:|"]
    for row in sorted((r for r in rows if r["version"] == "after"),
                      key=lambda r: r["onset_f1"])[:12]:
        lines.append(
            f"| {row['id']} | {row['onset_f1']*100:.2f}% | "
            f"{row['missed']} | {row['extra']} |"
        )
    lines += ["", "No filtering based on these diagnostics may be applied to the "
              "withheld test players or unseen songs. These results alone do not "
              "establish a causal pitch-detection fix.", ""]
    args.output.with_suffix(".md").write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
