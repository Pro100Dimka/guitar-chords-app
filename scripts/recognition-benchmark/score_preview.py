"""Audition the written Direct score, including GP tempo rounding and ties."""

import argparse
import csv
import subprocess
import xml.etree.ElementTree as ET
from itertools import groupby
from pathlib import Path

import numpy as np
from evaluate_duet_releases import read_score
from expression_preview import articulate
from score_cleanup import unpack
from tabs_preview import RATE, recordings

OUTPUT_RATE = 16000


def attacks(part, rows):
    """Keep one gesture per attack, regardless of string order or tied copies."""
    events = unpack(part)[0]
    groups = groupby(events, key=lambda event: event["tick"])
    gestures = (row for row in rows if row[0] == part.get("id"))
    for (_, group), row in zip(groups, gestures, strict=True):
        notes = list(group)
        if sorted(n["midi"] for n in notes) != sorted(map(int, row[6].split())):
            raise ValueError("Expression.csv does not match GP6.xml")
        for note in notes:
            yield note["string"], row[4].split(", ")


def synthesize(folder, samples):
    path = folder / "GP6.xml"
    parts = ET.parse(path).findall("part")
    score = read_score(path, 0)
    if not 1 <= len(parts) <= 2:
        raise ValueError("Expected one or two guitar parts")
    length = max(end for _, notes in score for _, end, _ in notes)
    mix = np.zeros((round(length * OUTPUT_RATE), 2), dtype=np.float32)
    bank = [
        (p, np.arange(len(x), dtype=float), np.asarray(x, dtype=float))
        for p, x in samples
    ]
    with (folder / "Expression.csv").open(encoding="utf-8-sig") as stream:
        rows = list(csv.reader(stream, delimiter=";"))[1:]
    for role, (part, (_, notes)) in enumerate(zip(parts, score, strict=True)):
        for (a, b, p), (string, marks) in zip(notes, attacks(part, rows), strict=True):
            pitch, axis, sample = bank[6 - string]
            start, stop = round(a * OUTPUT_RATE), round(b * OUTPUT_RATE)
            j = np.arange(stop - start)
            pos = j * RATE / OUTPUT_RATE * 2 ** ((p - pitch) / 12)
            sound = articulate(np.interp(pos, axis, sample, right=0), marks, p)
            mix[start:stop, role] += sound * np.minimum(1, (len(j) - j) / 160)
    mix += (0.42 if len(parts) == 2 else 1) * mix[:, ::-1].copy()
    mix *= 0.92 / max(0.001, abs(mix).max())
    return mix


def render(folder, samples):
    dest = folder / "Score.mp3"
    if dest.exists():
        raise FileExistsError(dest)
    mix = synthesize(folder, samples)
    subprocess.run(
        [
            "ffmpeg",
            "-n",
            "-loglevel",
            "error",
            "-f",
            "f32le",
            "-ar",
            str(OUTPUT_RATE),
            "-ac",
            "2",
            "-i",
            "-",
            "-b:a",
            "128k",
            str(dest),
        ],
        input=mix.astype("<f4", copy=False).tobytes(),
        check=True,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folders", nargs="+", type=Path)
    args = parser.parse_args()
    samples = recordings()
    for folder in args.folders:
        render(folder, samples)
