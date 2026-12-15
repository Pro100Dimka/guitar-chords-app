"""Audit tempo octave errors after independent scoring; NEVER modify inference.

Consumes the official evaluator's per-song result CSV. A correct quarter-note
tempo and a double/half tempo count separately at the frozen ±2% tolerance.
No album/title-specific rule, reference tempo, or score is passed to the app.
"""
import argparse
import collections
import csv
from pathlib import Path


def tempo_category(predicted, reference, tolerance=0.02):
    if not reference or not predicted:
        return "missing"
    truth = float(reference)
    bpm = float(predicted)
    if truth <= 0 or bpm <= 0:
        return "missing"
    # A regularly picked guitar part often creates 3:2 and 4:3 metrical
    # aliasing, not merely the familiar 2:1 octave. This is post-inference
    # diagnostics only: NO label, reference tempo or song ID enters recognition.
    for label, ratio in (
        ("correct", 1.0),
        ("double", 2.0), ("half", 0.5),
        ("three_halves", 1.5), ("two_thirds", 2.0 / 3.0),
        ("four_thirds", 4.0 / 3.0), ("three_quarters", 0.75),
    ):
        if abs(bpm / (truth * ratio) - 1.0) <= tolerance + 1e-12:
            return label
    return "other"


def read(path):
    with Path(path).open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def audit(input_file, output_file):
    songs = read(input_file)
    records = []
    for row in songs:
        if not row.get("reference_tempo"):
            continue
        item = {
            "id": row["id"],
            "reference_tempo": row["reference_tempo"],
            "native_tempo": row.get("native_tempo") or "",
            "tab_tempo": row.get("tab_tempo") or "",
            "native_class": tempo_category(row.get("native_tempo"), row["reference_tempo"]),
            "tab_class": tempo_category(row.get("tab_tempo"), row["reference_tempo"]),
            "bar_f1": row.get("bar_f1") or "",
            "tab_duration_recall": row.get("tab_duration_recall") or "",
        }
        records.append(item)
    if not records:
        raise ValueError("No tempo reference rows, cannot audit BPM octave accuracy")
    with Path(output_file).open("w", encoding="utf-8-sig", newline="") as out:
        writer = csv.DictWriter(out, fieldnames=list(records[0]))
        writer.writeheader()
        writer.writerows(records)
    counts = collections.Counter(row["tab_class"] for row in records)
    return counts, records


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("scores_csv", type=Path)
    cli.add_argument("--output", type=Path, default=Path("tempo-octave-audit.csv"))
    options = cli.parse_args()
    totals, rows = audit(options.scores_csv, options.output)
    print(f"Tempo reference files: {len(rows)}")
    for category in (
        "correct", "double", "half", "three_halves", "two_thirds",
        "four_thirds", "three_quarters", "other", "missing"
    ):
        print(f"{category}: {totals[category]}")
    for row in rows:
        if row["tab_class"] != "correct":
            print(f"{row['id']}: reference {row['reference_tempo']}, "
                  f"observed {row['tab_tempo']}, class {row['tab_class']}")
