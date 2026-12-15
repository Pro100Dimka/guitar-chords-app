"""Verify oracle phase diagnosis NEVER changes beat or score inference."""
import csv
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from evaluate import compare_bar_lines
from bar_phase_diagnostics import audit, phase_audit


class TestBarPhaseDiagnostics(unittest.TestCase):
    def test_shifted_downbeats_have_reference_only_recoverable_phase(self):
        truth = [0.5, 2.5, 4.5, 6.5]
        pred = [1.0, 3.0, 5.0, 7.0]
        result = phase_audit(truth, pred, 120.0)
        self.assertEqual(result["original_matches"], 0)
        self.assertEqual(result["best_shift_quarters"], -1.0)
        self.assertEqual(result["best_matches"], 4)
        self.assertTrue(result["possible_phase_displacement"])
        self.assertTrue(result["oracle_not_deployable"])
        self.assertEqual(pred, [1.0, 3.0, 5.0, 7.0])

    def test_unequal_meter_or_missing_bars_cannot_fake_correctness(self):
        truth = [0.5, 2.5, 4.5, 6.5]
        pred = [1.0, 4.0, 6.0]
        result = phase_audit(truth, pred, 120)
        self.assertFalse(result["possible_phase_displacement"])
        with self.assertRaisesRegex(ValueError, "Positive"):
            phase_audit(truth, pred, 0)

    def test_csv_reconstruction_matches_official_frozen_comparator(self):
        truth = [0.5, 2.5, 4.5, 6.5]
        pred = [1.0, 3.0, 5.0, 7.0]
        stats, detailed = compare_bar_lines(truth, pred)
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            for filename, rows in [
                ("test.csv", [dict(id="00_BN1_comp",dataset="GuitarSet",
                                   tab_tempo="120",bar_matches=str(stats["bar_matches"]))]),
                ("test-barlines.csv", [
                    dict(id="00_BN1_comp",stage="tab",**item) for item in detailed
                ]),
            ]:
                cols = list(dict.fromkeys(k for row in rows for k in row))
                with (root/filename).open("w", newline="") as file:
                    writer = csv.DictWriter(file, fieldnames=cols)
                    writer.writeheader()
                    writer.writerows(rows)
            results = audit(root/"test.csv",root/"test-barlines.csv")
            self.assertEqual(len(results), 1)
            self.assertEqual(results[0]["original_matches"], 0)
            self.assertEqual(results[0]["best_matches"], 4)


if __name__ == "__main__":
    unittest.main()
