"""Supplementary GuitarSet diagnostic, no changes to the standard benchmark.

python scripts/recognition-benchmark/string_positions.py --manifest scripts/recognition-benchmark/inputs.csv \
  --annotations corpus/annotation.zip --before corpus/basegset/scores \
  --after corpus/ready/scores --out string_positions.csv

Only use 'reopened' to represent saved scores. Count all official GuitarSet test
takes. The standard one-to-one assignment matches MIDI within 50 ms first.
'position' counts those same pairs with the same string AND same fret.
'given_hit' conditions on correct pitch/onset. 'recall' uses all reference notes,
'precision' uses all predicted notes. All reported percentages are unweighted
per-take means. 'joint' is an additional cross-check matching the full tuple
(MIDI, string, fret) first, in case unisons create multiple valid assignments.
Fret = rounded JAMS MIDI minus the corresponding standard open string.
Keep out-of-range annotation values in denominators, count them separately.
"""
import argparse
import collections
import csv
import json
import statistics
import zipfile
from pathlib import Path

from evaluate import match, to_music

TUNING = [40, 45, 50, 55, 59, 64]


def reference(archive, key):
    annotations = json.loads(archive.read(key + ".jams"))["annotations"]
    events = []
    channels = set()
    for a in annotations:
        if a["namespace"] != "note_midi":
            continue
        string = int(a["annotation_metadata"]["data_source"])
        assert 0 <= string < 6
        channels.add(string)
        for x in a["data"]:
            midi = round(x["value"])
            events.append((x["time"], x["time"] + x["duration"], midi,
                           string, midi - TUNING[string]))
    if channels != set(range(6)):
        raise ValueError(f"Missing JAMS note_midi channel in {key}: {channels}")
    return sorted(events, key=lambda n: n[:3])


def read_take(path, seconds):
    if not path.exists():
        return "missing", [], 0
    data = json.loads(path.read_text())
    tab = data.get("reopened")
    if not tab:
        return data.get("reopenError") or "no saved tab", [], 0
    notes, _, _ = to_music(tab, seconds)
    tunings = [track.get("tuning", TUNING) for track in [tab, *tab.get("tracks", [])]]
    return (
        "ok",
        [(n[0], n[1], n[2], n[8], n[2] - tunings[n[6]][n[8]]) for n in notes],
        sum(t != TUNING for t in tunings),
    )


def compare(folder, key, seconds, ref):
    status, pred, changed = read_take(folder / (key + ".json"), seconds)
    pairs = list(match(ref, pred, 0.050))
    exact_string = sum(r[3] == p[3] for r, p in pairs)
    exact_fret = sum(r[4] == p[4] for r, p in pairs)
    exact = sum(r[3:] == p[3:] for r, p in pairs)

    def position_key(notes):
        return [(n[0], n[1], n[2:]) for n in notes]

    joint = sum(1 for _ in match(position_key(ref), position_key(pred), 0.050))
    return {
        "status": status, "alternate_tunings": changed, "predicted": len(pred),
        "pitch_matches": len(pairs), "string_matches": exact_string,
        "fret_matches": exact_fret, "position_matches": exact, "joint_matches": joint,
        "position_given_hit": exact / max(1, len(pairs)),
        "position_recall": exact / max(1, len(ref)),
        "position_precision": exact / max(1, len(pred)),
        "position_f1": 2 * exact / max(1, len(ref) + len(pred)),
        "pitch_recall": len(pairs) / max(1, len(ref)),
        "pitch_precision": len(pairs) / max(1, len(pred)),
        "pitch_f1": 2 * len(pairs) / max(1, len(ref) + len(pred)),
    }


def main():
    parser = argparse.ArgumentParser()
    for field in ["manifest", "annotations", "before", "after", "out"]:
        parser.add_argument("--" + field, type=Path, required=True)
    args = parser.parse_args()
    with args.manifest.open(encoding="utf-8-sig") as source:
        selection = [r for r in csv.DictReader(source)
                     if r["dataset"] == "GuitarSet" and r["split"] == "test"]
    assert len(selection) == len({r["id"] for r in selection}) == 120
    rows = []
    with zipfile.ZipFile(args.annotations) as archive:
        for line in selection:
            key = line["id"]
            ref = reference(archive, key)
            seconds = int(line["samples_at_16000"]) / 16000
            row = dict(id=key, reference=len(ref),
                       outside_fret_range=sum(n[4] < 0 or n[4] > 24 for n in ref))
            for stage in ["before", "after"]:
                values = compare(getattr(args, stage), key, seconds, ref)
                row.update({stage + "_" + k: v for k, v in values.items()})
            rows.append(row)
    with args.out.open("w", newline="", encoding="utf-8-sig") as out:
        writer = csv.DictWriter(out, fieldnames=rows[0])
        writer.writeheader()
        writer.writerows(rows)
    for key in rows[0]:
        if key == "id":
            continue
        values = [r[key] for r in rows]
        if key.endswith("status"):
            print(key, collections.Counter(values))
        elif isinstance(values[0], float):
            print(key, round(100 * statistics.mean(values), 5))
        else:
            print(key, sum(values))


if __name__ == "__main__":
    main()
