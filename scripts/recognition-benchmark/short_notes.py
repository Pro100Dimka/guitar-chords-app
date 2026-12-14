"""Supplementary counts, not a filter. Run from benchmark data directory."""

import csv
import json
from pathlib import Path

from evaluate import match, reference, to_music, write


def short(note):
    return note[1] - note[0] < 0.100 - 1e-8


def counts(truth, notes, prefix):
    pairs = list(match(truth, notes, 0.05))
    return {
        prefix + "_all": len(notes),
        prefix + "_short": sum(short(n) for n in notes),
        prefix + "_short_unmatched": sum(short(n) for n in notes)
        - sum(short(p) for _, p in pairs),
        prefix + "_short_reference_attacks_found": sum(short(r) for r, _ in pairs),
    }


def main():
    all_rows = []
    for output in map(Path, ["before", "after"]):
        with (output / "all.csv").open(encoding="utf-8-sig") as f:
            rows = list(csv.DictReader(f))
        for row in rows:
            ds = row["dataset"]
            key = row["id"]
            ref = reference(key, ds)["notes"]
            score = json.loads((output / "scores" / (key + ".json")).read_text())
            raw = json.loads((output / "raw" / (key + ".json")).read_text())
            pred, _, _ = to_music(score["tab"], raw["duration"])
            native = [
                (n["start"], n["end"], n["midi"]) for n in raw.get("noteEvents", [])
            ]
            all_rows.append(
                dict(
                    version=str(output),
                    dataset=ds,
                    split=row["split"],
                    id=key,
                    reference_short=sum(short(n) for n in ref),
                    **counts(ref, native, "native"),
                    **counts(ref, pred, "tab"),
                )
            )
    write(Path("short-notes.csv"), all_rows)
    for version in ["before", "after"]:
        for ds in ["GAPS", "GuitarSet", "EGSet12", "synth", "real"]:
            group = [
                r
                for r in all_rows
                if r["version"] == version
                and r["split"] == "test"
                and (r["dataset"] == ds or ds == "real" and r["dataset"] != "synth")
            ]
            cols = [
                k for k in group[0] if k not in ("version", "dataset", "split", "id")
            ]
            print(version, ds, len(group), {k: sum(x[k] for x in group) for k in cols})


if __name__ == "__main__":
    main()
