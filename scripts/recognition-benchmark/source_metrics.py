"""Waveform comparison on full paired files, independent of note extraction."""

import argparse
import csv
import hashlib
import math
import statistics
import subprocess
import tempfile
from pathlib import Path

import numpy as np


def si_sdr(estimate, reference):
    """Centred scale-invariant SDR, in dB. Never align or crop using the reference."""
    if len(estimate) != len(reference) or not len(reference):
        raise ValueError("Empty or mismatched PCM")
    x = estimate.astype(np.float64) - estimate.mean(dtype=np.float64)
    y = reference.astype(np.float64) - reference.mean(dtype=np.float64)
    power = np.sum(y * y)
    if not power:
        raise ValueError("Silent reference")
    fitted = y * (np.sum(x * y) / power)
    signal = np.sum(fitted**2)
    error = np.sum((x - fitted) ** 2)
    if signal == 0:
        return -math.inf
    if error == 0:
        return math.inf
    return 10 * math.log10(signal / error)


def read(path, digest=None):
    raw = path.read_bytes()
    if digest is not None and hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError(f"Different input PCM: {path}")
    return np.frombuffer(raw, dtype="<i2")


def compare(args, row, tmp):
    key = row["id"]
    source = args.root / "vocal" / (key + ".pcm")
    audio = read(source, row["vocal_sha256"])
    result = {"id": key, "seconds": len(audio) / 16000}
    for route, label, target in [
        ("B", "instrumental", "mix"),
        ("C", "guitar", "guitar"),
    ]:
        if args.renderer:
            path = tmp / f"{key}-{label}.pcm"
            subprocess.run([args.renderer.resolve(), route, source, path], check=True)
        else:
            path = args.estimates / f"{key}-{label}.pcm"
        output = read(path)
        reference = read(args.root / target / (key + ".pcm"), row[target + "_sha256"])
        initial = si_sdr(audio, reference)
        predicted = si_sdr(output, reference)
        result[f"A_vs_{target}_db"] = initial
        result[f"{route}_vs_{target}_db"] = predicted
        result[f"{route}_improvement_db"] = predicted - initial
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path, help="prepare_routes.py output")
    parser.add_argument("csv", type=Path)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument(
        "--renderer", type=Path, help="build_source_renderer.sh executable"
    )
    source.add_argument("--estimates", type=Path, help="run_htdemucs.py PCM directory")
    args = parser.parse_args()
    with (args.root / "inputs.csv").open() as f:
        rows = list(csv.DictReader(f))
    if not rows or len({r["id"] for r in rows}) != len(rows):
        raise ValueError("Empty or duplicated manifest")
    with tempfile.TemporaryDirectory() as tmp:
        results = [compare(args, row, Path(tmp)) for row in rows]
    with args.csv.open("x", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=list(results[0]))
        writer.writeheader()
        writer.writerows(results)
    print("Recordings", len(results))
    for k in results[0]:
        if k.endswith("_db"):
            print(k, statistics.mean(r[k] for r in results))


if __name__ == "__main__":
    main()
