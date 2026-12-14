"""Distinguish possible downbeat phase errors from tempo and meter errors.

POST-INFERENCE evaluation ONLY: never send reference bar times or best shift to
the recognizer. The diagnostic compares a finite fixed set of quarter/half-
quarter phase shifts in source seconds, using the existing 70ms one-to-one
barline comparator. This is an oracle diagnostic, NOT deployable beat tracking.
"""
import argparse
import collections
import csv
import json
from pathlib import Path

from evaluate import compare_bar_lines


SHIFTS_IN_QUARTERS = (-2., -1., -.5, 0., .5, 1., 2.)


def phase_audit(reference_bars, predicted_bars, bpm):
    if bpm is None or bpm <= 0:
        raise ValueError("Positive nonzero tempo required for phase audit")
    if not reference_bars or not predicted_bars:
        raise ValueError("Missing complete barline sequences")
    original, _ = compare_bar_lines(reference_bars, predicted_bars)
    quarter_seconds = 60.0 / float(bpm)
    possible = []
    for shift in SHIFTS_IN_QUARTERS:
        shifted = sorted(x + shift * quarter_seconds for x in predicted_bars)
        # Shift outside the audio timeline cannot create valid anchors.
        if shifted[0] < 0:
            continue
        stats, _ = compare_bar_lines(reference_bars, shifted)
        possible.append((stats["bar_matches"], stats["bar_f1"], -abs(shift), shift))
    if not possible:
        raise ValueError("No valid phase-shift candidate")
    best_matches, best_f1, _, best_shift = max(possible)
    return {
        "original_matches": original["bar_matches"],
        "original_f1": original["bar_f1"],
        "best_shift_quarters": best_shift,
        "best_matches": best_matches,
        "best_f1": best_f1,
        "matches_gained_using_reference_oracle": best_matches - original["bar_matches"],
        "possible_phase_displacement": (
            original["bar_matches"] == 0
            and best_matches >= 3 and best_f1 >= 0.7
            and best_shift != 0
        ),
        "oracle_not_deployable": True,
    }


def read_rows(path):
    with Path(path).open(encoding="utf-8-sig", newline="") as file:
        return list(csv.DictReader(file))


def audit(summary_file, barlines_file):
    summary = {row["id"]: row for row in read_rows(summary_file)}
    grouped = collections.defaultdict(list)
    for row in read_rows(barlines_file):
        if row.get("stage") == "tab":
            grouped[row["id"]].append(row)
    records = []
    for ident in sorted(summary):
        source = summary[ident]
        if not source.get("tab_tempo") or float(source["tab_tempo"]) <= 0:
            continue
        rows = grouped.get(ident, ())
        refs = sorted(float(row["reference_s"]) for row in rows
                      if row["status"] in ("match", "missed") and row.get("reference_s"))
        pred = sorted(float(row["predicted_s"]) for row in rows
                      if row["status"] in ("match", "extra") and row.get("predicted_s"))
        if not refs or not pred:
            continue
        result = phase_audit(refs, pred, float(source["tab_tempo"]))
        # The official frozen result must agree with reconstructed events.
        if int(source["bar_matches"]) != result["original_matches"]:
            raise ValueError(f"{ident}: inconsistent barline comparator")
        records.append({
            "id": ident,
            "dataset": source["dataset"],
            "reference_bars": len(refs),
            "predicted_bars": len(pred),
            **result,
        })
    if not records:
        raise ValueError("No comparable barline records; pass saved detailed CSV")
    return records


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("summary", type=Path)
    parser.add_argument("barlines", type=Path)
    parser.add_argument("--output", type=Path, default=Path("bar-phase-diagnostics.csv"))
    args = parser.parse_args()
    rows = audit(args.summary, args.barlines)
    with args.output.open("w", encoding="utf-8-sig", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    print(json.dumps({
        "analyzed": len(rows),
        "original_zero_match": sum(r["original_matches"] == 0 for r in rows),
        "possible_phase_displacement": sum(r["possible_phase_displacement"] for r in rows),
        "best_shift_quarters": dict(collections.Counter(
            str(r["best_shift_quarters"]) for r in rows
            if r["possible_phase_displacement"]
        ))
    }, indent=2))
    print("WARNING: shift found USING REFERENCE BARS is a DIAGNOSTIC ORACLE, "
          "not a legitimate inference correction or quality result.")


if __name__ == "__main__":
    main()
