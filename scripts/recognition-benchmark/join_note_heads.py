"""Align native Basic Pitch heads with independent annotated music events.

Only for offline TRAIN/VALIDATION research. Consumes the opt-in
`offline-note-features` native JSON and sealed GuitarSet annotations created
by guitar_event_targets.py. No annotations are used for running inference and
none of these files are shipped on Android or iOS.

Do not interpolate arbitrary time frames: the Basic Pitch streaming windows
have a known 68-sample seam rather than a uniform 256-sample time step.
"""
import argparse
import csv
import json
from pathlib import Path

import numpy as np

N_PITCH = 88
N_INPUT = 2
N_OUTPUT = 3
# Rust writes decimal seconds to 9 places, preserving enough precision for
# exact frame identity without accidental drift over full recordings.
FRAME_EPSILON_SECONDS = 2e-6


def join(raw, target):
    if raw.get("rawFrameHeadsVersion") != 1 or raw.get("rawFrameHeadsTruncated") is not False:
        raise ValueError("Missing or truncated native frame-head export")
    frames = raw.get("rawFrameHeads")
    if not isinstance(frames, list) or not frames:
        raise ValueError("Missing native model frames")
    if len(frames) != len(target["frame_seconds"]):
        raise ValueError("Mismatch between native and labelled frame counts")
    x = np.empty((len(frames), N_PITCH, N_INPUT), dtype=np.float32)
    for i, row in enumerate(frames):
        if not isinstance(row, list) or len(row) != 5:
            raise ValueError(f"Malformed native model frame {i}")
        times = np.asarray(row[:3], dtype=np.float64)
        expected = [target["frame_seconds"][i], target["frame_start_seconds"][i],
                    target["frame_end_seconds"][i]]
        if not np.all(np.isfinite(times)) or not np.allclose(
            times, expected, rtol=0, atol=FRAME_EPSILON_SECONDS
        ):
            raise ValueError(f"Native frame-clock mismatch at frame {i}")
        heads = np.asarray(row[3:5], dtype=np.float32)
        if heads.shape != (2, N_PITCH) or not np.isfinite(heads).all():
            raise ValueError(f"Invalid native pitch/onset head at frame {i}")
        if np.any(heads < -1e-4) or np.any(heads > 1.0001):
            raise ValueError(f"Native head outside [0,1] at frame {i}")
        x[i] = np.clip(heads.T, 0, 1)
    y = np.stack((
        target["occupancy"].astype(np.float32),
        (target["onset_count"] > 0).astype(np.float32),
        (target["offset_count"] > 0).astype(np.float32)
    ), axis=-1)
    mask = np.ones_like(y, dtype=np.float32)
    mask[:, :, 2] = target["offset_mask"]
    if np.any((y < 0) | (y > 1)) or not np.isfinite(x).all():
        raise ValueError("Nonfinite or invalid supervision targets")
    return {"features": x, "labels": y, "loss_mask": mask,
            "frame_seconds": target["frame_seconds"].astype(np.float64),
            "onset_count": target["onset_count"].copy(),
            "offset_count": target["offset_count"].copy()}


def create(manifest, heads, labels, output):
    """Fail closed when the sealed split or any model-frame alignment drifts."""
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    records = []
    with Path(manifest).open(encoding="utf-8-sig", newline="") as handle:
        rows = list(csv.DictReader(handle))
    if not rows or len({row["id"] for row in rows}) != len(rows):
        raise ValueError("Empty or duplicate training manifest")
    for row in rows:
        if row["split"] not in ("train", "validation"):
            raise ValueError("Locked test or unknown split must not enter training")
        if not row["id"] or "/" in row["id"] or "\\" in row["id"] or ".." in row["id"]:
            raise ValueError("Invalid corpus identifier")
        native = Path(heads) / (row["id"] + ".json")
        reference = Path(labels) / row["split"] / (row["id"] + ".npz")
        if not native.is_file() or not reference.is_file():
            raise FileNotFoundError(f"Missing native or labelled training source for {row['id']}")
        info = json.loads(native.read_bytes())
        with np.load(reference, allow_pickle=False) as target:
            data = join(info, target)
        if int(row["frame_count"]) != data["features"].shape[0]:
            raise ValueError("Training-manifest frame-count drift")
        target = output / row["split"]
        target.mkdir(exist_ok=True)
        destination = target / (row["id"] + ".npz")
        if destination.exists():
            raise FileExistsError(destination)
        np.savez_compressed(destination, **data)
        records.append({"id": row["id"], "split": row["split"],
                        "frame_count": data["features"].shape[0],
                        "onsets": int(data["onset_count"].sum()),
                        "offsets": int(data["offset_count"].sum())})
    if {row["split"] for row in records} != {"train", "validation"}:
        raise ValueError("Require independent train and validation players")
    return records


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--training-manifest", type=Path, required=True)
    parser.add_argument("--heads", type=Path, required=True)
    parser.add_argument("--labels", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = create(args.training_manifest, args.heads, args.labels, args.output)
    print(f"Joined {len(result)} train/validation takes to independent "
          "pitch/onset/offset heads. No test labels shipped.")


if __name__ == "__main__":
    main()
