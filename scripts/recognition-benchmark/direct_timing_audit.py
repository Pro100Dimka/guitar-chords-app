"""Measure Direct export timing against pre-quantization events, not ground truth."""

import argparse
import csv
from pathlib import Path
from xml.etree import ElementTree as ET

import numpy as np
from score_cleanup import unpack


def table(path):
    with path.open(encoding="utf-8-sig", newline="") as fp:
        return list(csv.reader(fp, delimiter=";"))[1:]


def audit(directory):
    parts = ET.parse(directory / "GP6.xml").findall("part")
    expected = table(directory / "Expression.csv")
    measured = np.asarray([float(r[1]) for r in table(directory / "Technique.csv")])
    lengths = []
    tempo = None
    changes = 0
    for measure in parts[0].findall("measure"):
        meter = measure.find("attributes/time")
        if meter is not None:
            quarters = (
                4 * int(meter.findtext("beats")) / int(meter.findtext("beat-type"))
            )
        sound = measure.find("direction/sound[@tempo]")
        if sound is not None:
            tempo = float(sound.get("tempo"))
            changes += 1
        if not tempo:
            raise ValueError("Missing initial tempo")
        lengths.append(60 * quarters / tempo)
    played = measured[0] + np.r_[0, np.cumsum(lengths)]
    if len(played) != len(measured) + 1:
        raise ValueError("Measure count changed")
    drift = np.max(abs(played[:-1] - measured))
    if {r[0] for r in expected} != {part.get("id") for part in parts}:
        raise ValueError("Part IDs changed")
    errors = []
    for part in parts:
        notes, _, bars = unpack(part)
        ticks = [b["tick"] for b in bars] + [bars[-1]["tick"] + bars[-1]["ticks"]]
        times = np.interp([n["tick"] for n in notes], ticks, played)
        # Match successive repetitions of the same pitch in order.
        scored = sorted((n["midi"], t) for n, t in zip(notes, times, strict=True))
        raw = sorted(
            (int(p), float(r[2]))
            for r in expected
            if r[0] == part.get("id")
            for p in r[-1].split()
        )
        if [p for p, _ in scored] != [p for p, _ in raw]:
            raise ValueError(f"Pitch counts changed in {part.get('id')}")
        errors.extend(abs(t - s) for (_, t), (_, s) in zip(scored, raw, strict=True))
    return len(errors), changes, drift, np.asarray(errors)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    folder = parser.parse_args().folder
    paths = (
        [folder]
        if (folder / "GP6.xml").exists()
        else sorted(p.parent for p in folder.glob("*/GP6.xml"))
    )
    if not paths:
        parser.error("No GP6.xml found")
    print("song notes tempo_marks max_bar_ms p95_note_ms max_note_ms")
    for d in paths:
        count, marks, drift, delta = audit(d)
        print(
            d.name,
            count,
            marks,
            *(
                round(1000 * x, 1)
                for x in (drift, np.percentile(delta, 95), delta.max())
            ),
        )
