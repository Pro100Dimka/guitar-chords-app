"""Compare harmonic-line proposals with independent electric guitar annotation."""

import argparse
import csv
from pathlib import Path

import numpy as np
import soundfile as sf
from evaluate_duet_releases import labels, matches
from harmonic_line import select, spans
from scipy.signal import resample_poly


def evaluate(folder, output):
    rows = []
    for path in sorted(folder.glob("*.wav")):
        x, rate = sf.read(path, dtype="float32", always_2d=True)
        if x.shape[1] == 1:
            x = np.repeat(x, 2, axis=1)
        if x.shape[1] != 2:
            raise ValueError(path)
        y = resample_poly(x, 16000, rate, axis=0)
        notes = [(t, e, p, 0) for line in select(spans(y)) for t, e, p, *_ in line]
        target = labels(folder, [path.stem])
        midpoint = sum(
            any(u <= (t + e) / 2 < v and q == p for u, v, q, _ in target)
            for t, e, p, r in notes
        )
        rows.append(
            [
                path.stem,
                len(target),
                len(notes),
                midpoint,
                matches(target, notes),
                matches(target, notes, releases=True),
            ]
        )
    if not rows:
        raise ValueError("No WAV recordings")
    with output.open("x", encoding="utf-8-sig", newline="") as fh:
        writer = csv.writer(fh, delimiter=";")
        writer.writerow(
            [
                "Запись",
                "Эталон",
                "Кандидаты до объединения",
                "Высота в середине",
                "Высота и атака",
                "Также длительность",
            ]
        )
        writer.writerows(rows)
    print(np.array([r[1:] for r in rows]).sum(0))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    evaluate(args.folder, args.output)
