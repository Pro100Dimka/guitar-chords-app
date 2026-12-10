"""Strict time-weighted quarter-note tempo on variable and constant test scores."""

import argparse
import functools
import itertools
import json
import statistics
from pathlib import Path

import mido
from compare_runs import read, write
from evaluate import prediction


@functools.cache
def midi_tempi(path, end):
    """Use the unshifted MIDI clock. Cut off only the unlabelled render tail."""
    song = mido.MidiFile(path)
    changes = {0: 500000}
    for track in song.tracks:
        tick = 0
        for event in track:
            tick += event.time
            if event.type == "set_tempo":
                changes[tick] = event.tempo
    result = []
    time = 0.0
    ticks = sorted(changes)
    for index, tick in enumerate(ticks):
        rate = changes[tick]
        stop = end
        if index + 1 < len(ticks):
            stop = min(
                end,
                time
                + mido.tick2second(ticks[index + 1] - tick, song.ticks_per_beat, rate),
            )
        if stop > time:
            result.append((time, stop, 60_000_000 / rate))
        time = stop
    return result


def playback_tempi(tab, duration):
    if not tab or tab.get("unmetered"):
        return []
    grid = tab.get("grid", [])
    tempo = tab["tempo"]
    if not grid:
        start = tab.get("audioOffset", 0)
        end = duration
        if "barCount" in tab:
            end = (
                start
                + tab["barCount"]
                * tab["beatsPerBar"]
                * 4
                / tab.get("beatUnit", 4)
                * 60
                / tempo
            )
        return [(start, end, tempo)]
    origin = grid[0]["beats"][0]
    scale = tab.get("sourceTempo", tempo) / tempo
    spans = []
    for bar in grid:
        beats = [origin + (t - origin) * scale for t in bar["beats"]]
        for a, b in itertools.pairwise(beats):
            spans.append((a, b, 240 / bar["denominator"] / (b - a)))
    return spans


def overlap(reference, spans):
    """Integrate exact intersections in seconds. Uncovered reference time scores 0."""
    index = 0
    for start, stop, bpm in reference:
        while index < len(spans) and spans[index][1] <= start:
            index += 1
        pos = index
        covered = correct = 0.0
        while pos < len(spans) and spans[pos][0] < stop:
            a, b, observed = spans[pos]
            length = min(stop, b) - max(start, a)
            covered += length
            if abs(observed / bpm - 1) <= 0.02 + 1e-12:
                correct += length
            pos += 1
        yield {
            "from_s": start,
            "to_s": stop,
            "bpm": bpm,
            "labelled_s": stop - start,
            "covered_s": covered,
            "correct_s": correct,
            "accuracy": correct / (stop - start),
        }


def evaluate(root, versions):
    results = []
    intervals = []
    summary = []
    for ds in ["synth", "Slakh"]:
        slakh = ds == "Slakh"
        data = root / "holdout" if slakh else root
        for version in versions:
            path = data / version
            for row in read(path / "all.csv"):
                if row["dataset"] != ds:
                    continue
                key = row["id"]
                labels = (data / "references" if slakh else Path("synth")) / (
                    key + ".json"
                )
                meters = json.loads(labels.read_bytes())["meters"]
                ref = (
                    midi_tempi(data / "midi" / (key + ".mid"), meters[-1][1])
                    if slakh
                    else [(a, b, 240 * n / d / (b - a)) for a, b, (n, d) in meters]
                )
                raw = path / "raw" / (key + ".json")
                score = path / "scores" / (key + ".json")
                saved = json.loads(score.read_bytes()) if score.exists() else {}
                native = json.loads(raw.read_bytes()) if raw.exists() else {}
                for stage in ["tab", "reopened"]:
                    tab = prediction(saved.get(stage), native)
                    spans = playback_tempi(tab, float(row["seconds"]))
                    parts = list(overlap(ref, spans))
                    meta = {
                        "version": version,
                        "dataset": ds,
                        "id": key,
                        "stage": stage,
                        "variable": len({round(r[2], 6) for r in ref}) > 1,
                    }
                    intervals.extend({**meta, **p} for p in parts)
                    record = {
                        **meta,
                        **{
                            field: sum(x[field] for x in parts)
                            for field in ["labelled_s", "covered_s", "correct_s"]
                        },
                    }
                    record["accuracy"] = record["correct_s"] / record["labelled_s"]
                    results.append(record)
            for stage in ["tab", "reopened"]:
                for category in ["all", "constant", "variable"]:
                    items = [
                        r
                        for r in results
                        if r["version"] == version
                        and r["dataset"] == ds
                        and r["stage"] == stage
                        and (
                            category == "all"
                            or r["variable"] == (category == "variable")
                        )
                    ]
                    summary.append(
                        {
                            "version": version,
                            "dataset": ds,
                            "stage": stage,
                            "tempo": category,
                            "files": len(items),
                            "accuracy": statistics.mean(r["accuracy"] for r in items),
                        }
                    )
    write(root / "local-tempo.csv", results)
    write(root / "local-tempo-intervals.csv", intervals)
    write(root / "local-tempo-summary.csv", summary)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("--versions", nargs="+", default=["main", "prev", "new"])
    args = parser.parse_args()
    evaluate(args.root, args.versions)
