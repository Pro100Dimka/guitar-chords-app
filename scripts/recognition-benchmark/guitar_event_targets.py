"""GuitarSet note-head/onset/offset supervision for OFFLINE desktop experiments.

Outputs real note annotations on the exact non-uniform Basic Pitch model-frame
clock used by the production Rust analyzer. This is a labelled TRAIN/validation
dataset creator, not a runtime recognizer. It may not be imported or bundled by
Android/iOS and must not be used on the locked GuitarSet TEST split for training.

IMPORTANT: GuitarSet JAMS note-off is an annotated event/gate, not proof of the
precise acoustic string-release moment. Offset labels require that caveat.
"""
import argparse
import bisect
import csv
import hashlib
import io
import json
from pathlib import Path
import zipfile

import numpy as np

# Keep in sync with android/song-fingerprint/src/chord_notes.rs.
INPUT_RATE = 16_000
MODEL_RATE = 22_050
FRAME_HOP = 256
WINDOW_HOP = 36_164
FRAMES_PER_WINDOW = 142  # after removing the first/last 15 model frames
FIRST_MIDI = 21
NOTE_COUNT = 88


def frame_clock(pcm_samples):
    """(center, start, end) seconds for each *actual* Rust NoteFrame."""
    if not isinstance(pcm_samples, int) or pcm_samples < INPUT_RATE:
        raise ValueError("At least one second of 16 kHz PCM is required")
    duration = pcm_samples / INPUT_RATE
    center = []
    win = 0
    while True:
        for frame in range(FRAMES_PER_WINDOW):
            pos = win * WINDOW_HOP + frame * FRAME_HOP
            if pos * INPUT_RATE >= pcm_samples * MODEL_RATE:
                break
            center.append(pos / MODEL_RATE)
        else:
            win += 1
            continue
        break
    if not center or center[0] != 0 or any(b <= a for a, b in zip(center, center[1:])):
        raise ValueError("Invalid native model frame mapping")
    mids = [(a + b) * 0.5 for a, b in zip(center, center[1:])]
    starts = [0.0, *mids]
    ends = [*mids, duration]
    return np.asarray(center, dtype=np.float64), np.asarray(starts, dtype=np.float64), np.asarray(ends, dtype=np.float64)


def nearest_frame(centers, when):
    i = bisect.bisect_left(centers, when)
    if i >= len(centers):
        return len(centers) - 1
    if i and abs(centers[i - 1] - when) <= abs(centers[i] - when):
        return i - 1
    return i


def targets(events, samples):
    centers, starts, ends = frame_clock(samples)
    n = len(centers)
    # Counts allow repeated notes at one pitch/time to be audited separately.
    onset_count = np.zeros((n, NOTE_COUNT), dtype=np.uint8)
    occupancy = np.zeros((n, NOTE_COUNT), dtype=np.uint8)
    offset_count = np.zeros((n, NOTE_COUNT), dtype=np.uint8)
    offset_mask = np.ones((n, NOTE_COUNT), dtype=np.uint8)
    duration = samples / INPUT_RATE
    for event in events:
        begin, finish, midi = event
        if not (0 <= begin < finish <= duration + 0.001):
            raise ValueError("Invalid annotated note onset/offset")
        if not FIRST_MIDI <= midi < FIRST_MIDI + NOTE_COUNT:
            continue
        pitch = midi - FIRST_MIDI
        end = min(finish, duration)
        onset_index = nearest_frame(centers, begin)
        onset_count[onset_index, pitch] = min(255, int(onset_count[onset_index, pitch]) + 1)
        # An event that finishes at file end offers no observed acoustic
        # release. Do not turn a recording boundary into a learned mute.
        if end < duration - 0.02:
            offset_index = nearest_frame(centers, end)
            offset_count[offset_index, pitch] = min(255, int(offset_count[offset_index, pitch]) + 1)
        else:
            offset_mask[-1, pitch] = 0
        lo = bisect.bisect_right(ends, begin)
        for i in range(lo, n):
            if starts[i] >= end:
                break
            if ends[i] > begin and starts[i] < end:
                occupancy[i, pitch] = 1
    return {
        "frame_seconds": centers,
        "frame_start_seconds": starts,
        "frame_end_seconds": ends,
        "onset_count": onset_count,
        "occupancy": occupancy,
        "offset_count": offset_count,
        "offset_mask": offset_mask,
    }


def annotation_events(archive, key):
    annotations = json.loads(archive.read(key + ".jams"))["annotations"]
    notes = [
        (float(row["time"]), float(row["time"] + row["duration"]), int(round(row["value"])))
        for ann in annotations if ann["namespace"] == "note_midi"
        for row in ann["data"]
    ]
    return sorted(notes)


def assignment(song_id, published_split, validation_player="05"):
    if published_split != "train":
        return "locked_test"
    player = song_id.split("_", 1)[0]
    return "validation" if player == validation_player else "train"


def create(manifest, pcm_root, annotation_zip, output_dir, validation_player="05"):
    output = Path(output_dir)
    output.mkdir(parents=True, exist_ok=True)
    rows = []
    with zipfile.ZipFile(annotation_zip) as archive:
        for row in csv.DictReader(Path(manifest).open(encoding="utf-8-sig")):
            if row["dataset"] != "GuitarSet":
                continue
            split = assignment(row["id"], row["split"], validation_player)
            if split == "locked_test":
                # Held-out labels must not enter model training even by accident.
                continue
            pcm = Path(pcm_root) / (row["id"] + ".pcm")
            data = pcm.read_bytes()
            count = len(data) // 2
            if len(data) % 2 or count != int(row["samples_at_16000"]):
                raise ValueError(f"PCM sample-count mismatch for {row['id']}")
            if hashlib.sha256(data).hexdigest() != row["pcm_sha256"]:
                raise ValueError(f"PCM SHA-256 mismatch for {row['id']}")
            result = targets(annotation_events(archive, row["id"]), count)
            where = output / split
            where.mkdir(exist_ok=True)
            file = where / (row["id"] + ".npz")
            if file.exists():
                raise FileExistsError(file)
            np.savez_compressed(file, **result)
            rows.append({"id": row["id"], "split": split, "pcm_sha256": row["pcm_sha256"],
                         "frame_count": len(result["frame_seconds"]),
                         "positive_onsets": int(result["onset_count"].sum()),
                         "positive_offsets": int(result["offset_count"].sum())})
    with (output / "training-manifest.csv").open("w", encoding="utf-8", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=["id", "split", "pcm_sha256", "frame_count",
                                                 "positive_onsets", "positive_offsets"])
        writer.writeheader()
        writer.writerows(rows)
    return rows


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("--inputs", type=Path, required=True)
    cli.add_argument("--pcm-root", type=Path, required=True)
    cli.add_argument("--annotations", type=Path, required=True)
    cli.add_argument("--output", type=Path, required=True)
    cli.add_argument("--validation-player", default="05")
    args = cli.parse_args()
    result = create(args.inputs, args.pcm_root, args.annotations, args.output,
                    args.validation_player)
    print(f"Created {len(result)} labelled train/validation GuitarSet examples. "
          "No held-out test labels exported; do not ship this data with FreeTune.")


if __name__ == "__main__":
    main()
