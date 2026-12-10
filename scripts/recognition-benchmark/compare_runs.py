"""Aggregate complete runs with explicit denominators and signed changes."""

import argparse
import csv
import statistics
from pathlib import Path


def read(path):
    with path.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def write(path, rows):
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(
            f, fieldnames=list(dict.fromkeys(k for r in rows for k in r))
        )
        writer.writeheader()
        writer.writerows(rows)


# Counts are totals. A lower missed or extra count is an improvement.
TOTALS = [
    "seconds",
    "reference_notes",
    "tab_predicted",
    "tab_matches",
    "tab_missed",
    "tab_extra",
    "native_predicted",
    "native_matches",
    "native_missed",
    "native_extra",
    "bar_matches",
    "reference_bars",
    "bar_missed",
    "bar_extra",
    "tab_tracks",
    "reference_tracks",
    "track_matches",
    "reopened_predicted",
    "reopened_matches",
    "reopened_missed",
    "reopened_extra",
    "reopened_bar_matches",
    "reopened_bar_missed",
    "reopened_bar_extra",
    "reopen_changed_notes",
]
RATES = [
    "tab_exists",
    "unmetered",
    "native_tempo_ok",
    "tab_tempo_ok",
    "meter_accuracy",
    "gaps_static_meter",
    "gaps_supported_meter",
    "bar_exact",
    "bar_all_correct",
    "bar_f1",
    "bar_precision",
    "bar_recall",
    "native_chord_accuracy",
    "app_chord_accuracy",
    "native_precision",
    "native_recall",
    "native_f1",
    "native_duration_recall",
    "native_release_recall",
    "tab_precision",
    "tab_recall",
    "tab_f1",
    "tab_duration_recall",
    "tab_release_recall",
    "tab_physical_duration_recall",
    "measured_release_recall",
    "tab_notated_duration_recall",
    "track_exact",
    "track_f1",
    "track_precision",
    "track_recall",
    "technique_accuracy",
    "attack_kind_recall",
    "reopen_timing_exact",
    "reopened_exists",
    "reopened_tempo_ok",
    "reopened_meter_accuracy",
    "reopened_bar_exact",
    "reopened_bar_all_correct",
    "reopened_bar_f1",
    "reopened_precision",
    "reopened_recall",
    "reopened_f1",
    "reopened_track_f1",
    "reopened_physical_duration_recall",
    "reopened_notated_duration_recall",
    "reopened_release_recall",
    "reopened_duration_recall",
    "reopened_gaps_static_meter",
]


def stats(rows):
    for field in RATES + TOTALS:
        sample = [float(r[field]) for r in rows if r.get(field)]
        if sample:
            value = statistics.mean(sample) * 100 if field in RATES else sum(sample)
            yield field, len(sample), value


def verify(rows, expected_ids):
    if {r["id"] for r in rows} != expected_ids or len(rows) != len(expected_ids):
        raise ValueError(
            "The file list or row count differs from the frozen input list"
        )


def load(root, version):
    recordings = read(root / version / "all.csv")
    mixes = read(root / "holdout" / version / "all.csv")
    for rows, filename in [(recordings, "inputs.csv"), (mixes, "slakh_holdout.csv")]:
        expected = read(Path(__file__).with_name(filename))
        verify(rows, {r["id"] for r in expected})
    meter = {r["id"]: r for r in read(root / version / "gaps-meter.csv")}
    for r in recordings:
        if r["dataset"] == "GAPS":
            m = meter[r["id"]]
            r["gaps_static_meter"] = m["accuracy"]
            r["reopened_gaps_static_meter"] = m["reopened_accuracy"]
            if m["coverage"] == "supported":
                r["gaps_supported_meter"] = m["accuracy"]
    return recordings + mixes


def group(rows):
    yield "existing", [r for r in rows if r["dataset"] != "Slakh"]
    recorded = [r for r in rows if r["dataset"] not in {"Slakh", "synth"}]
    yield "recorded", recorded
    for split in ["train", "test"]:
        yield "recorded_" + split, [r for r in recorded if r["split"] == split]
    for name in sorted({r["dataset"] for r in rows}):
        yield name, [r for r in rows if r["dataset"] == name]


def compare(root, versions):
    results = {}
    songs = []
    for v in versions:
        rows = load(root, v)
        songs.extend({"version": v, **r} for r in rows)
        for name, batch in group(rows):
            for metric, n, value in stats(batch):
                result = results.setdefault(
                    (name, metric),
                    {
                        "group": name,
                        "metric": metric,
                        "n": n,
                        "unit": "%"
                        if metric in RATES
                        else "s"
                        if metric == "seconds"
                        else "count",
                    },
                )
                if result["n"] != n:
                    raise ValueError(f"Reference coverage drift for {name}/{metric}")
                result[v] = value
    for result in results.values():
        for old in versions[:-1]:
            new = versions[-1]
            start = result[old]
            diff = result[new] - start
            result["delta_" + new + "_vs_" + old] = diff
            result["relative_pct_" + new + "_vs_" + old] = (
                diff * 100 / start if start else ""
            )
    write(root / "comparison.csv", list(results.values()))
    write(root / "songs.csv", songs)
    for suffix in ["sections", "tracks", "barlines"]:
        # Stream the joined detail tables (hundreds of thousands of bar lines).
        source = [
            p / ("all-" + suffix + ".csv")
            for v in versions
            for p in [root / v, root / "holdout" / v]
        ]
        headers = {}
        for path in source:
            with path.open(encoding="utf-8-sig") as f:
                headers.update(dict.fromkeys(next(csv.reader(f))))
        with (root / (suffix + ".csv")).open(
            "w", encoding="utf-8-sig", newline=""
        ) as f:
            writer = csv.DictWriter(f, fieldnames=["version", *headers])
            writer.writeheader()
            for path in source:
                with path.open(encoding="utf-8-sig", newline="") as data:
                    writer.writerows(
                        {"version": path.parent.name, **r} for r in csv.DictReader(data)
                    )


def profile(rows):
    duration = sum(float(r["seconds"]) for r in rows)
    elapsed = sum(float(r["elapsed"]) for r in rows)
    rss = [float(r["peak_rss_mib"]) for r in rows]
    return {
        "native_elapsed_s": elapsed,
        "native_cpu_s": sum(float(r["cpu_s"]) for r in rows),
        "rtf": elapsed / duration,
        "peak_rss_mib": max(rss),
        "median_rss_mib": statistics.median(rss),
    }


def ablation(root):
    expected = read(root / "inputs.csv")
    ids = {r["id"] for r in expected}
    if ids != {
        r["id"]
        for r in read(Path(__file__).with_name("inputs.csv"))
        if r["dataset"] == "synth"
    }:
        raise ValueError("Paired test IDs changed")
    groups = []
    songs = []
    libraries = set()
    for name in ["mix", "vocal", "guitar"]:
        for route in "A" if name == "guitar" else "ABCD":
            path = root / name / route
            rows = read(path / "all.csv")
            perf = read(path / "performance.csv")
            verify(rows, ids)
            verify(perf, ids)
            libraries.add((path / "native-sha256.txt").read_text().strip())
            pcm = {r["id"]: r[name + "_sha256"] for r in expected}
            if any(
                r["route"] != route or pcm[r["id"]] != r["pcm_sha256"] for r in perf
            ):
                raise ValueError(f"Source/route mismatch for {path}")
            lookup = {r["id"]: r for r in perf}
            meta = {"input": name, "route": route}
            songs.extend({**meta, **r, **lookup[r["id"]]} for r in rows)
            summary = {**meta, **profile(perf), "files": len(rows)}
            for k, n, val in stats(rows):
                summary[k] = val
                if n != len(rows):
                    summary[k + "_n"] = n
            groups.append(summary)
    if len(libraries) != 1:
        raise ValueError("Multiple native builds used during the comparison")
    write(root / "songs.csv", songs)
    write(root / "summary.csv", groups)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("root", type=Path)
    p.add_argument("--versions", nargs="+", default=["main", "prev", "new"])
    p.add_argument("--ablation", action="store_true")
    args = p.parse_args()
    if args.ablation:
        ablation(args.root)
    else:
        compare(args.root, args.versions)
