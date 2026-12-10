"""Independent production-frame-to-label pairing tests; no real test labels."""
import csv
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np

from guitar_event_targets import targets
from join_note_heads import create, join


def synthetic(samples=16000):
    gt = targets([(0.10, 0.40, 52), (0.45, 0.8, 67)], samples)
    raw = {"rawFrameHeadsVersion": 1, "rawFrameHeadsTruncated": False,
           "rawFrameHeads": []}
    for center, left, right in zip(gt["frame_seconds"],
                                   gt["frame_start_seconds"],
                                   gt["frame_end_seconds"]):
        raw["rawFrameHeads"].append([
            round(float(center), 9), round(float(left), 9),
            round(float(right), 9), [0.0] * 88, [0.0] * 88
        ])
    raw["rawFrameHeads"][12][3][52-21] = .8
    raw["rawFrameHeads"][12][4][52-21] = .9
    return gt, raw


class TestJoinNoteHeads(unittest.TestCase):
    def test_keeps_independent_targets_and_nonuniform_clock(self):
        labels, raw = synthetic(48000)
        data = join(raw, labels)
        self.assertEqual(data["features"].shape[1:], (88, 2))
        self.assertEqual(data["labels"].shape, data["loss_mask"].shape)
        self.assertEqual(data["labels"].shape[2], 3)
        np.testing.assert_allclose(data["features"][12, 52-21], [.8, .9], atol=1e-6)
        self.assertEqual(data["labels"][:, 52-21, 1].sum(), 1)
        self.assertEqual(data["labels"][:, 52-21, 2].sum(), 1)
        self.assertEqual(data["labels"][:, 52-21, 0].max(), 1)
        self.assertGreater(data["frame_seconds"][142] - data["frame_seconds"][141], 0)
        self.assertLess(data["frame_seconds"][142] - data["frame_seconds"][141], .01)

    def test_rejects_boundary_drift_malformed_heads_and_truncation(self):
        label, raw = synthetic()
        raw["rawFrameHeads"][9][0] += .003
        with self.assertRaisesRegex(ValueError, "frame-clock mismatch"):
            join(raw, label)
        raw["rawFrameHeads"][9][0] -= .003
        raw["rawFrameHeads"][12][3] = [2.0] * 88
        with self.assertRaisesRegex(ValueError, "outside"):
            join(raw, label)
        raw["rawFrameHeads"][12][3] = [0.] * 88
        raw["rawFrameHeadsTruncated"] = True
        with self.assertRaisesRegex(ValueError, "truncated"):
            join(raw, label)

    def test_realistic_manifest_requires_independent_player_validation(self):
        with TemporaryDirectory() as root:
            root = Path(root)
            target = root / "targets"
            native = root / "native"
            native.mkdir()
            names = ["00_BN1_comp", "05_BN1_solo"]
            rows = []
            for split, name in zip(("train", "validation"), names):
                data, raw = synthetic()
                (target / split).mkdir(parents=True)
                np.savez_compressed(target / split / (name + ".npz"), **data)
                (native / (name + ".json")).write_text(json.dumps(raw))
                rows.append({"id": name, "split": split,
                             "frame_count": len(data["frame_seconds"])})
            manifest = root / "manifest.csv"
            with manifest.open("w", newline="") as handle:
                writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
                writer.writeheader()
                writer.writerows(rows)
            result = create(manifest, native, target, root / "joined")
            self.assertEqual(len(result), 2)
            self.assertEqual({row["split"] for row in result},
                             {"train", "validation"})
            self.assertTrue((root / "joined" / "train" /
                             (names[0] + ".npz")).is_file())
            with np.load(root / "joined" / "train" / (names[0]+".npz"),
                         allow_pickle=False) as sample:
                self.assertEqual(sample["labels"].shape[-1], 3)
            rows[1]["split"] = "locked_test"
            with manifest.open("w", newline="") as handle:
                writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
                writer.writeheader()
                writer.writerows(rows)
            with self.assertRaisesRegex(ValueError, "Locked test"):
                create(manifest, native, target, root / "reject")


if __name__ == "__main__":
    unittest.main()
