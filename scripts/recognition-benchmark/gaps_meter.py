"""Supplementary meter report. No predictions are used to determine eligibility.

Only score performances with one explicit, unambiguous meter across the full
MusicXML, using the interval bracketed by verified syncpoints. This leaves
mixed meters and pickups declared as a meter change out of this extra table.
They remain part of the full note and barline evaluation.
"""

import argparse
import csv
import json
import statistics
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from evaluate import interval_accuracy, prediction, to_music, write
from fetch_public import retrieve

SUPPORTED = {(2, 4), (3, 4), (4, 4), (5, 4), (6, 8), (7, 8), (12, 8)}


def read_signature(xml):
    meters = set()
    for signature in ET.fromstring(xml).iter("time"):
        beats = signature.findall("beats")
        units = signature.findall("beat-type")
        if len(beats) != 1 or len(units) != 1:
            return None
        try:
            meters.add((int(beats[0].text), int(units[0].text)))
        except (TypeError, ValueError):
            return None
    return next(iter(meters)) if len(meters) == 1 else None


def check(row, archive, output):
    key = row["id"]
    scorehash = key.split("_", 1)[1]
    prefix = Path("gaps", key)
    midi = archive.read(f"gaps_v1/midi/{scorehash}-fine-aligned.mid")
    times = archive.read(f"gaps_v1/syncpoints/{scorehash}-syncpoints.json")
    if (
        midi != prefix.with_suffix(".mid").read_bytes()
        or times != prefix.with_suffix(".json").read_bytes()
    ):
        raise ValueError(
            f"MusicXML archive does not match aligned MIDI and markers for {key}"
        )
    signature = read_signature(archive.read(f"gaps_v1/musicxml/{scorehash}.xml"))
    result = {k: row[k] for k in ["id", "title", "split"]}
    if signature is None:
        return {**result, "coverage": "mixed_or_ambiguous"}
    duration = prefix.with_suffix(".pcm").stat().st_size / 32000
    sync = json.loads(times)
    first = max(0, sync[0][1])
    end = min(duration, sync[-1][1])
    source = output / "raw" / (key + ".json")
    path = output / "scores" / (key + ".json")
    raw = json.loads(source.read_bytes()) if source.exists() else {}
    score = json.loads(path.read_bytes()) if path.exists() else {}
    tab = prediction(score.get("tab"), raw)
    _, _, meters = to_music(tab, duration)
    _, _, restored = to_music(prediction(score.get("reopened"), raw), duration)
    return {
        **result,
        "coverage": "supported"
        if signature in SUPPORTED
        else "outside_requested_meters",
        "meter": f"{signature[0]}/{signature[1]}",
        "from_s": first,
        "to_s": end,
        "reopened_accuracy": interval_accuracy(
            [(first, end, list(signature))], restored, duration
        ),
        "accuracy": interval_accuracy(
            [(first, end, list(signature))], meters, duration
        ),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    retrieve(
        (
            17152440,
            "gaps_v1_no_audio.zip",
            "gaps.zip",
            "6a12e3ea1c865ae7a0abab95c9ed1b58",
        )
    )
    with (
        open("gaps.tsv", encoding="utf-8") as f,
        zipfile.ZipFile("gaps.zip") as archive,
    ):
        rows = [
            check(r, archive, args.output) for r in csv.DictReader(f, delimiter="\t")
        ]
    write(args.output / "gaps-meter.csv", rows)
    for split in ["train", "test"]:
        for label in ["all_static", "supported"]:
            values = [
                r["accuracy"]
                for r in rows
                if r["split"] == split
                and "accuracy" in r
                and (label == "all_static" or r["coverage"] == "supported")
            ]
            print(split, label, len(values), statistics.mean(values))
