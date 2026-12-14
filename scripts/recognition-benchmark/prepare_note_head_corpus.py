"""Prepare supervised acoustic-event samples from native model-head features.

Desktop-only training utility. Processes only explicitly requested GuitarSet
TRAIN recordings. Maintains the published GuitarSet backing-family split and
uses a disjoint validation player. Does not supply labels to the recognizer,
touch production builds, or copy reference events to mobile artifacts.
"""
import argparse
import csv
import hashlib
import json
from pathlib import Path
import zipfile

import numpy as np

from guitar_event_targets import INPUT_RATE, annotation_events, targets
from join_note_heads import join


def prepare(manifest, pcm_dir, annotation_zip, native_dir, output, validation_player="05"):
    if not (len(validation_player) == 2 and validation_player.isdigit()):
        raise ValueError("Validation player must be a two-digit GuitarSet performer")
    with Path(manifest).open(encoding="utf-8-sig", newline="") as stream:
        inventory = {r["id"]: r for r in csv.DictReader(stream)
                     if r["dataset"] == "GuitarSet"}
    files = sorted(Path(native_dir).glob("*.json"))
    if not files:
        raise ValueError("No opt-in native model-head JSON recordings")
    if len(set(p.stem for p in files)) != len(files):
        raise ValueError("Duplicate native identifiers")
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    rows = []
    with zipfile.ZipFile(annotation_zip) as archive:
        for filename in files:
            ident = filename.stem
            if ident not in inventory:
                raise ValueError(f"{ident}: unknown GuitarSet recording")
            record = inventory[ident]
            if record["split"] != "train":
                raise ValueError("Held-out GuitarSet test label would enter training")
            if "/" in ident or "\\" in ident or ".." in ident:
                raise ValueError("Invalid song identifier")
            path = Path(pcm_dir) / (ident + ".pcm")
            pcm = path.read_bytes()
            if len(pcm) % 2 or len(pcm) // 2 != int(record["samples_at_16000"]):
                raise ValueError(f"{ident}: PCM duration mismatch")
            if hashlib.sha256(pcm).hexdigest() != record["pcm_sha256"]:
                raise ValueError(f"{ident}: PCM SHA-256 mismatch")
            raw = json.loads(filename.read_bytes())
            if not isinstance(raw, dict) or abs(raw.get("duration", -1) - len(pcm) / (2*INPUT_RATE)) > 0.001:
                raise ValueError(f"{ident}: native duration mismatch")
            annotations = targets(annotation_events(archive, ident), len(pcm)//2)
            aligned = join(raw, annotations)
            split = "validation" if ident.split("_")[0] == validation_player else "train"
            dest = output / split
            dest.mkdir(exist_ok=True)
            file = dest / (ident + ".npz")
            if file.exists():
                raise FileExistsError(file)
            np.savez_compressed(file, **aligned)
            rows.append({"id": ident, "split": split, "pcm_sha256": record["pcm_sha256"],
                         "frame_count": aligned["features"].shape[0],
                         "n_onsets": int(aligned["onset_count"].sum()),
                         "n_offsets": int(aligned["offset_count"].sum())})
    if {r["split"] for r in rows} != {"train", "validation"}:
        raise ValueError("Validation player absent or training recordings missing")
    with (output / "corpus-manifest.csv").open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    return rows


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--manifest", type=Path, required=True)
    a.add_argument("--pcm-dir", type=Path, required=True)
    a.add_argument("--annotations", type=Path, required=True)
    a.add_argument("--native-dir", type=Path, required=True)
    a.add_argument("--output", type=Path, required=True)
    a.add_argument("--validation-player", default="05")
    args = a.parse_args()
    result = prepare(args.manifest, args.pcm_dir, args.annotations, args.native_dir,
                     args.output, args.validation_player)
    print(f"Prepared {len(result)} verified guitar takes. "
          f"Training {sum(r['split']=='train' for r in result)}, "
          f"validation {sum(r['split']=='validation' for r in result)}. "
          "No held-out test audio labels exported.")


if __name__ == "__main__":
    main()
