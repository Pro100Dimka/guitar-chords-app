"""Prepare the separate, frozen 60-take GuitarSet performer-disjoint benchmark.

This module consumes the official archives already obtained by fetch_public.py.
It never downloads, trains, runs inference, or uses the user's private audio.
"""
import argparse
import collections
import csv
import hashlib
import json
import math
from pathlib import Path
import wave
import zipfile

MANIFEST = Path(__file__).with_name("guitarset-performer-holdout-60.json")


def load_manifest(path=MANIFEST):
    manifest = json.loads(Path(path).read_text(encoding="utf-8"))
    takes = manifest["recordings"]
    split_players = manifest["selection"]["performers"]
    expected = {"train": 40, "validation": 10, "holdout": 10}
    if len(takes) != 60 or len({t["id"] for t in takes}) != 60:
        raise ValueError("Expected 60 unique frozen recording IDs")
    if collections.Counter(t["split"] for t in takes) != expected:
        raise ValueError("Unexpected split sizes")
    for split, players in split_players.items():
        if set(players) != {t["player"] for t in takes if t["split"] == split}:
            raise ValueError("Performer assignment drift")
    if len({p for players in split_players.values() for p in players}) != sum(
        len(players) for players in split_players.values()
    ):
        raise ValueError("Performer leakage")
    for player in {t["player"] for t in takes}:
        groups = {(t["style"], t["take"]) for t in takes if t["player"] == player}
        if groups != {
            (style, take) for style in ("BN", "Funk", "Jazz", "Rock", "SS")
            for take in ("comp", "solo")
        }:
            raise ValueError("Style/take stratification drift")
    return manifest


def tasks():
    """Same (id, split, dataset) contract as run_audio.tasks(), separate split."""
    return [
        (t["id"], t["split"], "GuitarSet")
        for t in load_manifest()["recordings"]
    ]


def prepared_tasks(workdir=Path(".")):
    """Refuse accidental use of the primary benchmark's reference cache."""
    marker = workdir / "reference-manifest.json"
    if not marker.is_file() or json.loads(marker.read_text(encoding="utf-8")) != load_manifest():
        raise ValueError("Prepare the frozen performer-holdout working directory first")
    items = tasks()
    if any(not (workdir / "references" / f"{key}.json").is_file() for key, _, _ in items):
        raise ValueError("Missing prepared performer-holdout references")
    return items


def verify_archive(path, info):
    if path.stat().st_size != info["size_bytes"]:
        raise ValueError(f"Unexpected archive size: {path}")
    with path.open("rb") as source:
        if hashlib.file_digest(source, "md5").hexdigest() != info["md5"]:
            raise ValueError(f"Unexpected archive checksum: {path}")


def note_reference(take, annotation, corrected):
    # Same standard (onset, offset, MIDI) note triples as evaluate.reference().
    # Keep the string-wise metadata separately, with simultaneous unisons.
    anns = annotation["annotations"]
    sources = [a for a in anns if a["namespace"] == "note_midi"]
    if sorted(int(a["annotation_metadata"]["data_source"]) for a in sources) != list(range(6)):
        raise ValueError(f"Missing per-string note labels: {take['id']}")
    duration = float(annotation["file_metadata"]["duration"])
    shift = float(take["note_onset_offset_seconds"]) if corrected else 0.0
    notes = []
    strings = []
    for src in sources:
        string = int(src["annotation_metadata"]["data_source"])
        for row in src["data"]:
            t, length, pitch = map(float, (row["time"], row["duration"], row["value"]))
            if not all(map(math.isfinite, (t, length, pitch))) or length <= 0:
                raise ValueError(f"Invalid note label: {take['id']}")
            start, end = t + shift, t + shift + length
            # A documented offset can make a very first label a few ms
            # earlier than recording start. Do not fabricate negative audio.
            if corrected:
                start = max(0.0, min(start, duration))
                end = max(0.0, min(end, duration))
            if end <= start:
                raise ValueError(f"Out-of-recording annotation: {take['id']}")
            midi = math.floor(pitch + 0.5)
            notes.append([start, end, midi])
            strings.append([start, end, midi, string, pitch])
    beats = next(a["data"] for a in anns if a["namespace"] == "beat_position")
    meter = beats[0]["value"]
    if not all(
        b["value"]["num_beats"] == meter["num_beats"]
        and b["value"]["beat_units"] == meter["beat_units"] for b in beats
    ):
        raise ValueError("Unexpected meter change in GuitarSet")
    out = {
        "notes": sorted(notes),
        "bars": [b["time"] for b in beats if b["value"]["position"] == 1],
        "meter": [meter["num_beats"], meter["beat_units"]],
        "tempo": next(a["data"][0]["value"] for a in anns if a["namespace"] == "tempo"),
        "reference_provenance": {
            "record_id": 3371780,
            "annotation_member": take["annotation_member"],
            "note_onset_offset_seconds": shift,
            "timing_correction_issue": "https://github.com/marl/GuitarSet/issues/5",
        },
        "string_note_labels": sorted(strings),
    }
    if take["take"] == "comp":
        chords = [a for a in anns if a["namespace"] == "chord"]
        if len(chords) > 1:
            out["chords"] = [
                [x["time"], x["time"] + x["duration"], x["value"]]
                for x in chords[-1]["data"]
            ]
    # Corrections address the erroneous note annotations only, not the
    # published accompaniment/downbeat or chord-label timeline.
    return out


def prepare(annotations, mic_zip, mic_dir, output):
    manifest = load_manifest()
    sources = manifest["release"]["archives"]
    verify_archive(annotations, sources["annotations"])
    if mic_zip is not None:
        verify_archive(mic_zip, sources["mic"])

    output = output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    # Keep the separate protocol's inputs and cached references outside the
    # primary benchmark directory, to prevent silently overwriting its data.
    if (output / "reference-manifest.json").exists():
        raise ValueError("Choose a fresh output directory")
    if (output / "references").exists() or (output / "references_raw").exists():
        raise ValueError("Reference directories already exist")
    refs = {}
    with zipfile.ZipFile(annotations) as z:
        audio = zipfile.ZipFile(mic_zip) if mic_zip is not None else None
        try:
            for take in manifest["recordings"]:
                id_ = take["id"]
                annotation_bytes = z.read(take["annotation_member"])
                if hashlib.sha256(annotation_bytes).hexdigest() != take["annotation_sha256"]:
                    raise ValueError(f"Annotation hash mismatch: {id_}")
                if audio is not None:
                    wav = audio.read(take["mic_member"])
                else:
                    wav = (mic_dir / take["mic_member"]).read_bytes()
                if hashlib.sha256(wav).hexdigest() != take["mic_sha256"]:
                    raise ValueError(f"Audio hash mismatch: {id_}")
                # Verify the recording duration against its published reference.
                import io
                annotation = json.loads(annotation_bytes)
                with wave.open(io.BytesIO(wav)) as source:
                    if source.getnchannels() != 1:
                        raise ValueError(f"Not a monophonic microphone take: {id_}")
                    mic_length = source.getnframes() / source.getframerate()
                if abs(mic_length - float(annotation["file_metadata"]["duration"])) > .001:
                    raise ValueError(f"Recording length mismatch: {id_}")
                refs[id_] = (
                    note_reference(take, annotation, corrected=False),
                    note_reference(take, annotation, corrected=True),
                )
        finally:
            if audio is not None:
                audio.close()

    (output / "references").mkdir()
    (output / "references_raw").mkdir()
    for id_, (raw, corrected) in refs.items():
        (output / "references_raw" / f"{id_}.json").write_text(json.dumps(raw) + "\n", encoding="utf-8")
        (output / "references" / f"{id_}.json").write_text(json.dumps(corrected) + "\n", encoding="utf-8")
    with (output / "input-list.tsv").open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f, delimiter="\t", lineterminator="\n")
        writer.writerow(["id", "split", "dataset", "mic_member", "mic_sha256"])
        for take in manifest["recordings"]:
            writer.writerow([take["id"], take["split"], "GuitarSet", take["mic_member"], take["mic_sha256"]])
    (output / "tasks.json").write_text(json.dumps(tasks(), indent=2) + "\n", encoding="utf-8")
    (output / "reference-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print("Verified 60 microphone WAVs and JAMS annotations; wrote", output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--annotations", type=Path, default=Path("annotation.zip"))
    audio = parser.add_mutually_exclusive_group(required=True)
    audio.add_argument("--mic-zip", type=Path, help="Official full mono.zip from fetch_public.py")
    audio.add_argument("--mic-dir", type=Path, help="Directory of original verified mic WAV members")
    parser.add_argument("--output", type=Path, required=True, help="New isolated benchmark working directory")
    args = parser.parse_args()
    prepare(args.annotations, args.mic_zip, args.mic_dir, args.output)
