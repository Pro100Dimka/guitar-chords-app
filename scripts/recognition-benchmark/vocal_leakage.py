"""Post-hoc paired leakage diagnostic. No analysis library or model is called."""

import argparse
import csv
import json
import math
import zipfile
from pathlib import Path

from evaluate import match, prediction, to_music
from prepare_routes import checksum, singing


def unmatched(ref, notes):
    # Preserve multiplicity even for simultaneous unisons and duplicate notes.
    indexed = [(a[0], a[1], a[2], i) for i, a in enumerate(notes)]
    used = {p[3] for _, p in match(ref, indexed, 0.050)}
    return [a for a in indexed if a[3] not in used]


def labelled_extras(guitar, estimated, vocal):
    extra = unmatched(guitar, estimated)
    return len(extra), sum(1 for _ in match(vocal, extra, 0.050))


def voice_notes(archive, voice, period, duration, annotator):
    if period <= 0:
        raise ValueError("Empty singing track")
    name = f"Annotations/Notes/{Path(voice).stem}_notes{annotator}.csv"
    labels = []
    for line in csv.reader(archive.read(name).decode("utf-8-sig").splitlines()):
        start, hz, length = map(float, line)
        midi = round(69 + 12 * math.log2(hz / 440))
        for i in range(math.ceil(duration / period)):
            t = i * period + start
            if t < duration:
                labels.append((t, min(duration, t + length), midi))
    return labels


def paired(root, synth, row, archive):
    key = row["id"]
    for condition in ("mix", "vocal"):
        if checksum(root / condition / f"{key}.pcm") != row[condition + "_sha256"]:
            raise ValueError(f"Unexpected PCM for {key}")
    period = len(singing(archive, row["voice"])) / 16000
    duration = (root / "vocal" / f"{key}.pcm").stat().st_size / 32000
    truth = json.loads((synth / f"{key}.json").read_text())["notes"]
    for annotator in ("A1", "A2"):
        voice = voice_notes(archive, row["voice"], period, duration, annotator)
        for route in "ABCD":
            entry = dict(id=key, route=route, annotator=annotator, vocal_notes=len(voice))
            for condition in ("mix", "vocal"):
                folder = root / condition / route
                raw = json.loads((folder / "raw" / f"{key}.json").read_text())
                score = json.loads((folder / "scores" / f"{key}.json").read_text())
                if abs(raw["duration"] - duration) > 0.0005:
                    raise ValueError(f"Inconsistent coverage for {key}")
                notes = to_music(prediction(score["reopened"], raw), duration)[0]
                extra, hits = labelled_extras(truth, notes, voice)
                entry[condition + "_extra"] = extra
                entry[condition + "_vocal_matches"] = hits
            # Chance coincidences measured against the same absent vocal line.
            entry["excess_matches"] = (
                entry["vocal_vocal_matches"] - entry["mix_vocal_matches"]
            )
            yield entry


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for arg in ("root", "synth", "vocadito_zip", "output"):
        p.add_argument(arg, type=Path)
    args = p.parse_args()
    with (args.root / "inputs.csv").open() as f, zipfile.ZipFile(args.vocadito_zip) as z:
        results = [
            entry for row in csv.DictReader(f)
            for entry in paired(args.root, args.synth, row, z)
        ]
    with args.output.open("x", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(results[0]))
        w.writeheader()
        w.writerows(results)


if __name__ == "__main__":
    main()

