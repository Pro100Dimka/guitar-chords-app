"""Label-export tests use synthetic annotations, not a real held-out benchmark."""
import csv
import hashlib
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import zipfile

import numpy as np

from guitar_event_targets import (
    MODEL_RATE, FRAME_HOP, FRAMES_PER_WINDOW, WINDOW_HOP,
    assignment, create, frame_clock, targets,
)


class TestGuitarEventTargets(unittest.TestCase):
    def test_exact_nonuniform_model_seam_matches_native_rust(self):
        center, left, right = frame_clock(3 * 16_000)
        self.assertEqual(center[0], 0.0)
        self.assertAlmostEqual(center[FRAMES_PER_WINDOW - 1],
                               (FRAMES_PER_WINDOW - 1) * FRAME_HOP / MODEL_RATE)
        self.assertAlmostEqual(center[FRAMES_PER_WINDOW], WINDOW_HOP / MODEL_RATE)
        self.assertAlmostEqual(center[FRAMES_PER_WINDOW] - center[FRAMES_PER_WINDOW - 1],
                               (WINDOW_HOP - (FRAMES_PER_WINDOW - 1) * FRAME_HOP)
                               / MODEL_RATE)
        self.assertEqual(left[0], 0.0)
        self.assertEqual(right[-1], 3.0)
        self.assertTrue(np.array_equal(left[1:], right[:-1]))
        self.assertTrue(np.all(right > left))
        self.assertLess(center[-1], 3.0)

    def test_onset_pitch_and_offset_are_three_independent_labels(self):
        event = [(0.1, 0.3, 64), (0.31, 0.6, 64), (0.31, 0.35, 67)]
        data = targets(event, 16_000)
        n = len(data["frame_seconds"])
        for name in ("onset_count", "occupancy", "offset_count", "offset_mask"):
            self.assertEqual(data[name].shape, (n, 88))
        pitch64 = 64 - 21
        self.assertEqual(data["onset_count"][:, pitch64].sum(), 2)
        self.assertEqual(data["offset_count"][:, pitch64].sum(), 2)
        self.assertGreater(data["occupancy"][:, pitch64].sum(), 20)
        self.assertEqual(data["onset_count"][:, 67 - 21].sum(), 1)
        self.assertEqual(data["offset_count"][:, 67 - 21].sum(), 1)

    def test_end_of_audio_is_not_false_acoustic_release_label(self):
        data = targets([(0.2, 1.0, 52)], 16_000)
        self.assertEqual(data["onset_count"][:, 52 - 21].sum(), 1)
        self.assertEqual(data["offset_count"][:, 52 - 21].sum(), 0)
        self.assertEqual(data["offset_mask"][-1, 52 - 21], 0)
        self.assertTrue(np.all(data["offset_mask"][:, 60 - 21] == 1))

    def test_train_validation_and_locked_test_never_overlap(self):
        self.assertEqual(assignment("00_Rock1_comp", "train"), "train")
        self.assertEqual(assignment("05_Rock1_solo", "train"), "validation")
        self.assertEqual(assignment("00_Rock1_solo", "test"), "locked_test")
        self.assertEqual(assignment("05_Rock1_solo", "test"), "locked_test")

    def test_manifest_sha_checks_and_held_out_skip(self):
        with TemporaryDirectory() as base:
            base = Path(base)
            pcm_dir = base / "gset"
            pcm_dir.mkdir()
            data = (np.zeros(16_000, dtype="<i2")).tobytes()
            checksum = hashlib.sha256(data).hexdigest()
            train_ids = ("00_BN1-120-C_comp", "05_BN1-120-C_comp")
            with (base / "inputs.csv").open("w", newline="") as output:
                writer = csv.DictWriter(output, fieldnames=["dataset", "split", "id",
                                                            "samples_at_16000", "pcm_sha256"])
                writer.writeheader()
                for song, split in [(*x,) for x in [
                    (train_ids[0], "train"), (train_ids[1], "train"),
                    ("02_BN1-120-C_solo", "test")]]:
                    writer.writerow(dict(dataset="GuitarSet", split=split, id=song,
                                         samples_at_16000=16_000, pcm_sha256=checksum))
            with zipfile.ZipFile(base / "annotation.zip", "w") as archive:
                for key in train_ids:
                    (pcm_dir / (key + ".pcm")).write_bytes(data)
                    annotation = {
                        "annotations": [{
                            "namespace": "note_midi",
                            "data": [{"time": 0.20, "duration": 0.32, "value": 52}]
                        }]
                    }
                    archive.writestr(key + ".jams", json.dumps(annotation))
            rows = create(base / "inputs.csv", pcm_dir, base / "annotation.zip",
                          base / "out")
            self.assertEqual(len(rows), 2)
            self.assertCountEqual([row["split"] for row in rows], ["train", "validation"])
            self.assertEqual(len(list((base / "out").rglob("*.npz"))), 2)
            self.assertFalse((base / "out" / "locked_test").exists())
            with np.load(base / "out" / "train" / (train_ids[0] + ".npz")) as arrays:
                self.assertEqual(arrays["onset_count"].sum(), 1)
                self.assertEqual(arrays["offset_count"].sum(), 1)
            (pcm_dir / (train_ids[0] + ".pcm")).write_bytes(data[:-2] + b"\x01\x00")
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                create(base / "inputs.csv", pcm_dir, base / "annotation.zip",
                       base / "another-out")


if __name__ == "__main__":
    unittest.main()
