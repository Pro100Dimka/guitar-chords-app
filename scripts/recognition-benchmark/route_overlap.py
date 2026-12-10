"""Development-only evidence diagnostic, without changing or rerunning inference."""

import argparse
import collections
import json
from pathlib import Path

from compare_runs import read, write
from evaluate import match, reference


def events(raw):
    streams = raw["separation"]["events"]
    if len(streams) != len(raw["noteEvents"]):
        raise ValueError("Missing source likelihoods")
    return [
        (
            n["start"],
            n["end"],
            n["midi"],
            i,
            n["noteEvidence"],
            n["onsetEvidence"],
            streams[i][3] / 100,
        )
        for i, n in enumerate(raw["noteEvents"])
    ]


def marginal(truth, base, other):
    """For new predictions, score only reference attacks not already explained."""
    common = {p[3] for _, p in match(base, other, 0.05)}
    tagged = [(*r[:3], i) for i, r in enumerate(truth)]
    hits = {r[3] for r, _ in match(tagged, base, 0.05)}
    residual = [r for r in tagged if r[3] not in hits]
    extra = [n for n in other if n[3] not in common]
    new_hits = {p[3] for _, p in match(residual, extra, 0.05)}
    standalone = {p[3] for _, p in match(truth, other, 0.05)}
    for n in other:
        agreed = n[3] in common
        yield n, agreed, n[3] in (standalone if agreed else new_hits)


def report(args):
    dev = [
        r for r in read(Path(__file__).with_name("inputs.csv")) if r["split"] == "train"
    ]
    counts = collections.defaultdict(collections.Counter)
    rows = []
    for record in dev:
        key = record["id"]
        dataset = record["dataset"]
        files = [path / "raw" / (key + ".json") for path in [args.c, args.d]]
        if args.partial and any(not p.is_file() for p in files):
            continue
        c, d = [json.loads(p.read_bytes()) for p in files]
        if c["separation"]["route"] != 2 or d["separation"]["route"] != 3:
            raise ValueError(f"Unexpected routes for {key}")
        if abs(c["duration"] - d["duration"]) > 0.0005:
            raise ValueError(f"Different durations for {key}")
        truth = reference(key, dataset)["notes"]
        left, right = events(c), events(d)
        for name, base, other in [("C", right, left), ("D", left, right)]:
            rows_by_kind = collections.defaultdict(collections.Counter)
            for event, agreed, hit in marginal(truth, base, other):
                kind = "shared" if agreed else "unique"
                measures = [("all", "all")]
                for label, value in zip(
                    ["noteEvidence", "onsetEvidence", "guitar"], event[4:], strict=True
                ):
                    measures.append((label, f"{min(3, int(value * 4)) * 0.25:.2f}"))
                for label, minimum in measures:
                    for source in ("all", dataset):
                        bucket = counts[source, name, kind, label, minimum]
                        bucket["predictions"] += 1
                        bucket["matches"] += int(hit)
                counts_file = rows_by_kind[kind]
                counts_file["predictions"] += 1
                counts_file["matches"] += int(hit)
            for kind in ("unique", "shared"):
                rows.append(
                    {
                        "dataset": dataset,
                        "id": key,
                        "route": name,
                        "kind": kind,
                        "predictions": rows_by_kind[kind]["predictions"],
                        "matches": rows_by_kind[kind]["matches"],
                    }
                )
    summary = []
    for (source, name, kind, label, minimum), counter in sorted(counts.items()):
        summary.append(
            {
                "dataset": source,
                "route": name,
                "kind": kind,
                "measure": label,
                "bin_lower": minimum,
                **counter,
                "precision": counter["matches"] / counter["predictions"],
            }
        )
    args.output.mkdir(exist_ok=True, parents=True)
    write(args.output / "overlap.csv", rows)
    write(args.output / "overlap-summary.csv", summary)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("c", type=Path)
    parser.add_argument("d", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--partial", action="store_true")
    report(parser.parse_args())
