"""Post-hoc metrics. Same pitch/time assignment as evaluate.py."""

import argparse
import json
from pathlib import Path
from evaluate import compare_tracks, compare_bar_lines, to_music, note_stats, match, write
from source_metrics import si_sdr, read
from vocal_leakage import labelled_extras


def compare(scene, folder):
    ref = json.loads((scene / "labels.json").read_text())
    truth = [n[:3] for n in ref["notes"]]
    baseline = folder / "A-score.json"
    if baseline.exists():
        tab = json.loads(baseline.read_text())["tab"]
        raw = json.loads((folder / "A.json").read_text())
        events = to_music(tab, raw["duration"])[0]
        original = {id(r) for r, _ in match(truth, events, .05)}
    for file in sorted(folder.glob("?-score.json")):
        letter = file.name[0]
        raw = json.loads((folder / (letter + ".json")).read_text())
        tab = json.loads(file.read_text())["tab"]
        pred, bars, _ = to_music(tab, raw["duration"])
        native = [(n["start"], n["end"], n["midi"]) for n in raw["noteEvents"]]
        row = dict(scene=scene.name, variant=letter, notes=len(truth),
                   tempo=ref["tempo"], estimated=tab.get("tempo") if tab else None,
                   native_f1=note_stats(truth, native)["f1"], **note_stats(truth, pred))
        if baseline.exists():
            hits = {id(r) for r, _ in match(truth, pred, .05)}
            row.update(lost_vs_A=len(original - hits), gained_vs_A=len(hits - original))
        row.update(compare_tracks(ref["notes"], pred)[0])
        row.update(compare_bar_lines(ref["bars"], bars)[0])
        for instrument in ("voice", "keys", "bass"):
            row[instrument] = labelled_extras(truth, pred, ref[instrument])[1]
        projection = folder / (letter + ".pcm")
        if projection.exists():
            for stem in ("guitar", "instrumental"):
                row["db_" + stem] = si_sdr(read(projection), read(scene / (stem + ".pcm")))
        yield row


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    for k in ("scenes", "results", "csv"):
        p.add_argument(k, type=Path)
    args = p.parse_args()
    write(args.csv, [r for path in sorted(args.results.glob("*-*"))
                     for r in compare(args.scenes / path.name, path)])
