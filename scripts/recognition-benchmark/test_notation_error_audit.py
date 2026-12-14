"""Regression controls: no song-specific fixes, test counts are post-inference."""
import csv
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from notation_error_audit import audit, classify


class TestNotationErrorAudit(unittest.TestCase):
    def row(self, ident="00_BN1-120-C_comp", reference="120", detected="120",
            bar_matches="0", bar_count_error="0", meter="0.98"):
        return {
            "id": ident, "reference_tempo": reference, "tab_tempo": detected,
            "bar_matches": bar_matches, "bar_count_error": bar_count_error,
            "reference_bars": "16", "meter_accuracy": meter,
            "tab_f1": ".82", "tab_duration_recall": ".55"
        }

    def test_phase_is_a_hypothesis_not_a_claim_of_verified_correction(self):
        suspect = classify(self.row())
        self.assertTrue(suspect["possible_bar_phase_error"])
        self.assertEqual(suspect["tempo_category"], "correct")
        self.assertFalse(classify(self.row(bar_matches="1"))["possible_bar_phase_error"])
        self.assertFalse(classify(self.row(bar_count_error="1"))["possible_bar_phase_error"])
        self.assertFalse(classify(self.row(meter=".85"))["possible_bar_phase_error"])
        self.assertFalse(classify(self.row(detected="180"))["possible_bar_phase_error"])

    def test_aliases_and_all_songs_are_counted_without_exclusion(self):
        with TemporaryDirectory() as temp:
            path = Path(temp) / "source.csv"
            entries = [
                self.row(ident="01_Rock1-120-A_comp"),
                self.row(ident="03_SS1-84-C_solo", reference="84", detected="126"),
                self.row(ident="05_Funk1-98-C_comp", reference="98", detected="130.6667"),
                self.row(ident="02_Jazz1-120-G_solo", bar_matches="7"),
            ]
            with path.open("w", newline="") as file:
                writer = csv.DictWriter(file, fieldnames=list(entries[0]))
                writer.writeheader()
                writer.writerows(entries)
            rows, stats = audit(path)
            self.assertEqual(stats["recordings"], 4)
            self.assertEqual(stats["suspected_bar_phase_error"], 1)
            self.assertEqual(stats["bpm_categories"]["three_halves"], 1)
            self.assertEqual(stats["bpm_categories"]["four_thirds"], 1)
            self.assertEqual(stats["bpm_categories"]["correct"], 2)
            self.assertEqual(len(rows), 4)
            entries.append(entries[0])
            with path.open("w", newline="") as file:
                writer = csv.DictWriter(file, fieldnames=list(entries[0]))
                writer.writeheader()
                writer.writerows(entries)
            with self.assertRaisesRegex(ValueError, "Duplicate"):
                audit(path)


if __name__ == "__main__":
    unittest.main()
