"""Test independent BPM/2 vs 2× error categories, without recognition labels."""
import csv
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from tempo_octaves import audit, tempo_category


class TestTempoOctaves(unittest.TestCase):
    def test_exact_and_close_tempo_octaves(self):
        checks = [
            (97, 97, "correct"),
            (194.060515, 97, "double"),
            (169.939512, 85, "double"),
            (180, 90, "double"),
            (45, 90, "half"),
            (126.03, 84, "three_halves"),
            (130.7, 98, "four_thirds"),
            (60, 90, "two_thirds"),
            (67.5, 90, "three_quarters"),
            (89, 90, "correct"),
            (170, 90, "other"),
            (None, 90, "missing"),
            (85, None, "missing"),
        ]
        for predicted, truth, expected in checks:
            with self.subTest(predicted=predicted, truth=truth):
                self.assertEqual(tempo_category(predicted, truth), expected)

    def test_report_uses_scored_rows_without_modifying_them(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "input.csv"
            with path.open("w", encoding="utf-8", newline="") as stream:
                writer = csv.DictWriter(
                    stream, fieldnames=["id", "reference_tempo", "native_tempo",
                                       "tab_tempo", "bar_f1", "tab_duration_recall"])
                writer.writeheader()
                writer.writerows([
                    dict(id="A", reference_tempo="85", native_tempo="170",
                         tab_tempo="170", bar_f1=".2", tab_duration_recall=".4"),
                    dict(id="B", reference_tempo="90", native_tempo="90",
                         tab_tempo="90", bar_f1=".9", tab_duration_recall=".8"),
                ])
            counts, rows = audit(path, Path(directory) / "audit.csv")
            self.assertEqual(counts["double"], 1)
            self.assertEqual(counts["correct"], 1)
            self.assertEqual(rows[0]["tab_class"], "double")
            self.assertEqual(rows[1]["bar_f1"], ".9")
            self.assertEqual(rows[1]["tab_duration_recall"], ".8")
            self.assertEqual(len(rows), 2)


if __name__ == "__main__":
    unittest.main()
