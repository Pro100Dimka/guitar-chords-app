"""Localize notation, meter and duration errors in frozen A/B CSV results.

Pure post-inference audit, not a detector, rescorer, score correction, or
training feature. Published test references may be analyzed only AFTER the
frozen recognition pipeline has produced predictions. Possible phase
misalignment remains a HYPOTHESIS until exact barline timings are inspected.
"""
import argparse
import collections
import csv
import json
from pathlib import Path

from tempo_octaves import tempo_category


def numeric(row, key):
    try:
        return float(row[key])
    except (ValueError, TypeError, KeyError):
        return float("nan")


def classify(row):
    bpm = tempo_category(row.get("tab_tempo"), row.get("reference_tempo"))
    exact_bar_count = numeric(row, "bar_count_error") == 0
    no_matching_downbeats = numeric(row, "bar_matches") == 0
    correct_meter = numeric(row, "meter_accuracy") >= 0.90
    # This combination provides evidence of a likely phase problem,
    # not of a proved shift. Real timing cannot be inferred from a CSV alone.
    suspected_phase = (
        bpm == "correct" and exact_bar_count
        and no_matching_downbeats and correct_meter
        and numeric(row, "reference_bars") >= 2
    )
    return {
        "id": row["id"],
        "family": row["id"].split("_")[1].split("-")[0],
        "tempo_category": bpm,
        "reference_tempo": row.get("reference_tempo"),
        "detected_tempo": row.get("tab_tempo"),
        "reference_bars": row.get("reference_bars"),
        "bar_matches": row.get("bar_matches"),
        "bar_count_error": row.get("bar_count_error"),
        "meter_accuracy": row.get("meter_accuracy"),
        "possible_bar_phase_error": suspected_phase,
        "tab_note_f1": row.get("tab_f1"),
        "tab_duration_recall": row.get("tab_duration_recall"),
    }


def audit(input_file):
    with Path(input_file).open(encoding="utf-8-sig", newline="") as stream:
        records = list(csv.DictReader(stream))
    if not records:
        raise ValueError("No evaluated songs")
    rows = [classify(item) for item in records]
    if len({x["id"] for x in rows}) != len(rows):
        raise ValueError("Duplicate song identifiers")
    stats = {
        "recordings": len(rows),
        "bpm_categories": dict(sorted(collections.Counter(
            r["tempo_category"] for r in rows
        ).items())),
        "zero_downbeat_match": sum(int(numeric(x, "bar_matches") == 0) for x in rows),
        "suspected_bar_phase_error": sum(r["possible_bar_phase_error"] for r in rows),
        "families": {
            key: {
                "n": sum(r["family"] == key for r in rows),
                "possible_phase": sum(r["family"] == key and
                                      r["possible_bar_phase_error"] for r in rows),
            }
            for key in sorted({r["family"] for r in rows})
        }
    }
    return rows, stats


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("evaluated_csv", type=Path)
    parser.add_argument("--output", type=Path, default=Path("notation-errors.json"))
    args = parser.parse_args()
    _, results = audit(args.evaluated_csv)
    args.output.write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(results, ensure_ascii=False, indent=2))
    print("NOTE: suspect phase is a hypothesis from counts, not a verified phase offset.")


if __name__ == "__main__":
    main()
