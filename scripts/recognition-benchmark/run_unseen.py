"""Score every generated composition through a specified library and TS checkout.

python generate_unseen.py unseen
python run_unseen.py unseen before --checkout "$OLD" --library "$LIB_OLD"
python run_unseen.py unseen after --checkout "$NEW" --library "$LIB_NEW"

Use a fresh output directory per revision. Only the summed mono input reaches
the recognizer. This sequential diagnostic reuses a process so peak_rss_mib
is a running process high-water mark rather than an isolated device benchmark.
"""

import argparse
import csv
import hashlib
import json
import subprocess
from pathlib import Path

from evaluate import compute, write
from run_routes import analyze


def score(root, output, checkout, keys):
    raw = [json.loads((output / "raw" / (k + ".json")).read_text()) for k in keys]
    result = subprocess.run(
        ["node", str(Path(__file__).with_name("score.cjs")), str(checkout.resolve())],
        input="".join(json.dumps(row) + "\n" for row in raw),
        stdout=subprocess.PIPE,
        text=True,
        check=True,
    )
    scores = [json.loads(line) for line in result.stdout.splitlines()]
    rows, slices = [], []
    (output / "scores").mkdir()
    for key, data, app in zip(keys, raw, scores, strict=True):
        (output / "scores" / (key + ".json")).write_text(json.dumps(app))
        ref = json.loads((root / "refs" / (key + ".json")).read_text())
        stats, sections = compute(key, "synth", data, app, ref)
        rows.append({"id": key, **stats})
        slices.extend({"id": key, **s} for s in sections)
    write(output / "results.csv", rows)
    write(output / "slices.csv", slices)


def run(root, output, checkout, library):
    with (root / "manifest.csv").open() as source:
        manifest = list(csv.DictReader(source))
    keys = [row["id"] for row in manifest]
    if len(set(keys)) != 16 or len(keys) != 16:
        raise ValueError("Expected all 16 unique compositions")
    output.mkdir(parents=True)
    (output / "raw").mkdir()
    (output / "sha256.txt").write_text(hashlib.sha256(library.read_bytes()).hexdigest())
    perf = []
    for row in manifest:
        key = row["id"]
        pcm = root / "mono" / (key + ".pcm")
        perf.append(analyze((key, pcm, row["pcm_sha256"], "D", library, output)))
    write(output / "performance.csv", perf)
    score(root, output, checkout, keys)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--checkout", type=Path, required=True)
    parser.add_argument("--library", type=Path, required=True)
    run(**vars(parser.parse_args()))
