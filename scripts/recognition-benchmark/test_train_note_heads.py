"""Synthetic smoke checks for the desktop-only 3-output acoustic postprocessor.

No claims about GuitarSet or actual model accuracy arise from these fixtures.
"""
import csv
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np
import torch

from train_note_heads import (
    TemporalNoteHeads, calibrate_validation, evaluate, make_window,
    native_head_baseline, read_example, records, train, training_weights
)


def sample(path, shift=0):
    n = 192
    x = np.zeros((n, 88, 2), np.float32)
    y = np.zeros((n, 88, 3), np.float32)
    m = np.ones_like(y)
    for pitch, onset, offset in ((52 - 21, 20 + shift, 67 + shift),
                                 (59 - 21, 98 - shift, 154 - shift)):
        x[onset:offset, pitch, 0] = 0.82
        x[onset, pitch, 1] = 0.94
        y[onset:offset, pitch, 0] = 1
        y[onset, pitch, 1] = 1
        y[offset, pitch, 2] = 1
    np.savez_compressed(
        path, features=x, labels=y, loss_mask=m,
        frame_seconds=np.arange(n, dtype=np.float64) * 256 / 22050
    )


class TestTrainNoteHeads(unittest.TestCase):
    def prepare(self, directory):
        root = Path(directory)
        entries = []
        for ident, split, shift in (
            ("00_BN1_solo", "train", 0),
            ("01_Funk1_comp", "train", 6),
            ("05_BN1_solo", "validation", 3),
        ):
            (root / split).mkdir(parents=True, exist_ok=True)
            sample(root / split / (ident + ".npz"), shift)
            entries.append({"id": ident, "split": split})
        with (root / "corpus-manifest.csv").open("w", newline="") as out:
            writer = csv.DictWriter(out, fieldnames=["id", "split"])
            writer.writeheader()
            writer.writerows(entries)
        return root

    def test_three_independent_heads_and_center_only_gradient(self):
        model = TemporalNoteHeads(8)
        features, targets, masks = make_window(
            np.ones((40, 88, 2), np.float32),
            np.ones((40, 88, 3), np.float32),
            np.ones((40, 88, 3), np.float32),
            start=0, window=32, context=16
        )
        self.assertEqual(features.shape, (2, 64, 88))
        self.assertEqual(targets.shape, (3, 64, 88))
        self.assertEqual(masks.shape, (3, 64, 88))
        self.assertEqual(float(masks[:, :16].sum()), 0.0)
        self.assertEqual(float(masks[:, 48:].sum()), 0.0)
        self.assertEqual(model(features.unsqueeze(0)).shape, (1, 3, 64, 88))

    def test_train_validate_and_save_only_independent_player(self):
        with TemporaryDirectory() as tmp:
            root = self.prepare(tmp)
            train_files, validation_files = records(root)
            self.assertEqual(len(train_files), 2)
            self.assertEqual(len(validation_files), 1)
            x, y, mask = read_example(validation_files[0][1])
            self.assertEqual((x.shape, y.shape, mask.shape),
                             ((192, 88, 2), (192, 88, 3), (192, 88, 3)))
            torch.set_num_threads(2)
            out = root / "experiment.pt"
            info = train(root, out, epochs=1, width=8, window=64, context=20,
                         batch_size=2, max_windows_per_take=2, seed=3)
            self.assertEqual(info["train_takes"], 2)
            self.assertEqual(info["validation_takes"], 1)
            self.assertEqual(info["best_epoch"], 1)
            self.assertTrue(out.is_file())
            self.assertTrue(out.with_suffix(".metrics.json").is_file())
            state = torch.load(out, map_location="cpu", weights_only=True)
            self.assertEqual(state["heads"], ("sustain", "onset", "offset"))
            self.assertEqual(state["train_players"], ["00", "01"])
            self.assertEqual(state["validation_players"], ["05"])
            self.assertIn("onset", state["validation_frame_metrics"])
            self.assertEqual(
                set(state["validation_calibration"]), {"sustain", "onset", "offset"}
            )
            self.assertEqual(set(info["validation_threshold_sweep"]),
                             {"sustain", "onset", "offset"})
            self.assertIn("DEVELOPMENT validation", info["threshold_selection_warning"])
            self.assertFalse(info["mobile_integration_approved"])
            self.assertEqual(
                set(info["native_head_baseline_frame"]), {"sustain", "onset"}
            )
            for key in ("sustain", "onset"):
                self.assertLessEqual(
                    info["native_head_baseline_frame"][key]["frame_f1"], 1.0
                )
            self.assertIn("offset", state["validation_frame_metrics"])
            self.assertIn("sustain", state["validation_frame_metrics"])
            self.assertLessEqual(info["best_validation_macro_frame_f1"], 1)
            self.assertGreater(info["model_parameters"], 1000)

    def test_validation_calibration_counts_every_positive_and_negative(self):
        with TemporaryDirectory() as tmp:
            root = self.prepare(tmp)
            _, val = records(root)
            model = TemporalNoteHeads(8)
            sweep = calibrate_validation(
                model, val, window=64, context=20, device=torch.device("cpu"),
                thresholds=(0.3, 0.5, 0.9)
            )
            self.assertEqual(set(sweep), {"sustain", "onset", "offset"})
            for name in sweep:
                rows = sweep[name]["sweep"]
                self.assertEqual([r["threshold"] for r in rows], [0.3, 0.5, 0.9])
                self.assertEqual(len({r["tp"] + r["fn"] for r in rows}), 1)
                self.assertGreaterEqual(rows[0]["fp"], rows[1]["fp"])
                self.assertGreaterEqual(rows[1]["fp"], rows[2]["fp"])
                self.assertIn(sweep[name]["selected_on_validation"], rows)
            with self.assertRaisesRegex(ValueError, "Calibration thresholds"):
                calibrate_validation(
                    model, val, 64, 20, torch.device("cpu"), thresholds=(0.0, 1.0)
                )

    def test_class_weight_cap_is_train_only_and_does_not_modify_labels(self):
        with TemporaryDirectory() as tmp:
            root = self.prepare(tmp)
            training, _ = records(root)
            default = training_weights(training)
            conservative = training_weights(training, positive_cap=8)
            self.assertEqual(default.shape, (3,))
            self.assertTrue(np.all(conservative >= 1.0))
            self.assertTrue(np.all(conservative <= 8.0))
            self.assertTrue(np.all(conservative <= default))
            with self.assertRaisesRegex(ValueError, "Invalid positive-event"):
                training_weights(training, positive_cap=0)
            with self.assertRaisesRegex(ValueError, "Invalid positive-event"):
                training_weights(training, positive_cap=101)

    def test_native_control_uses_identical_masks_and_denominators(self):
        with TemporaryDirectory() as tmp:
            root = self.prepare(tmp)
            _, val = records(root)
            native = native_head_baseline(val)
            self.assertEqual(set(native), {"sustain", "onset"})
            self.assertEqual(native["sustain"]["fn"], 0)
            self.assertEqual(native["onset"]["fn"], 0)
            self.assertGreater(native["sustain"]["tp"], 0)
            self.assertGreater(native["onset"]["tp"], 0)
            self.assertEqual(native["onset"]["fp"], 0)

    def test_deny_any_overlap_or_locked_test(self):
        with TemporaryDirectory() as tmp:
            root = self.prepare(tmp)
            path = root / "corpus-manifest.csv"
            old = path.read_text()
            (root / "validation" / "01_BN1_solo.npz").write_bytes(
                (root / "validation" / "05_BN1_solo.npz").read_bytes()
            )
            path.write_text(old.replace("05_BN1_solo,validation",
                                        "01_BN1_solo,validation"))
            with self.assertRaisesRegex(ValueError, "performer"):
                records(root)
            path.write_text(old.replace("05_BN1_solo,validation",
                                        "05_BN1_solo,test"))
            with self.assertRaisesRegex(ValueError, "Locked test"):
                records(root)

    def test_missing_validation_and_malformed_data_fail_closed(self):
        with TemporaryDirectory() as tmp:
            root = self.prepare(tmp)
            val = root / "validation" / "05_BN1_solo.npz"
            with np.load(val, allow_pickle=False) as src:
                values = {key: src[key].copy() for key in src.files}
            values["features"][3, 0, 0] = float("nan")
            np.savez_compressed(val, **values)
            with self.assertRaisesRegex(ValueError, "Corrupt"):
                read_example(val)


if __name__ == "__main__":
    unittest.main()
