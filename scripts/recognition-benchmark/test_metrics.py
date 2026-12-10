"""Checks against small hand-counted cases. No reference recordings required."""

import unittest

from evaluate import (
    compute,
    chord_key,
    gesture_recall,
    interval_accuracy,
    note_stats,
    to_music,
)


class TestMetrics(unittest.TestCase):
    def test_pitches_are_not_folded_and_cannot_be_reused(self):
        s = note_stats(
            [(0, 0.25, 42), (0.04, 0.31, 42), (0.5, 0.80, 55)],
            [(0.03, 0.23, 42), (0.5, 0.8, 67)],
        )
        self.assertEqual(s["matches"], 1)
        self.assertEqual(s["precision"], 0.5)
        self.assertEqual(s["recall"], 1 / 3)
        self.assertEqual(s["release_recall"], 1 / 3)

    def test_silence_and_missed_release(self):
        self.assertEqual(note_stats([(0, 0.25, 42)], [])["recall"], 0)
        self.assertEqual(
            note_stats([(0, 0.25, 42)], [(0, 0.12, 42)])["release_recall"], 0
        )

    def test_chord_bass_and_extensions(self):
        self.assertEqual(chord_key("C7b9/E", True), chord_key("C:7(b9)/3", False))
        self.assertNotEqual(chord_key("Cadd9", True), chord_key("C:maj", False))
        self.assertNotEqual(chord_key("Am7/G", True), chord_key("A:min7", False))
        self.assertEqual(interval_accuracy([(0, 1, "A")], [(0, 0.5, "A")], 1), 0.5)

    def test_offset_grid_pickup_and_ties(self):
        t = {
            "tempo": 120,
            "grid": [
                {
                    "tick": 0,
                    "beats": [0.3, 0.8],
                    "pickup": True,
                    "numerator": 2,
                    "denominator": 4,
                },
                {
                    "tick": 24,
                    "beats": [0.8, 1.35, 2.1],
                    "numerator": 2,
                    "denominator": 4,
                },
            ],
            "notes": [
                {
                    "tick": 12,
                    "string": 1,
                    "fret": 2,
                    "duration": 12,
                    "tie": True,
                    "soundingSeconds": 0.52,
                },
                {"tick": 24, "string": 1, "fret": 2, "duration": 12},
            ],
        }
        notes, bars, _ = to_music(t, 2.1)
        self.assertEqual(len(notes), 1)
        self.assertAlmostEqual(notes[0][0], 0.55)
        self.assertAlmostEqual(notes[0][1], 1.075)
        self.assertEqual(notes[0][2:5], [47, 1, 0.52])
        self.assertEqual(bars, [0.8])

    def test_no_tempo_cannot_earn_a_correct_default(self):
        for tempo, flag in [(60, True), (80, False)]:
            tab = {
                "tempo": tempo,
                "beatsPerBar": 4,
                "unmetered": flag,
                "notes": [{"string": 0, "fret": 2, "tick": 0}],
            }
            d, _ = compute(
                "",
                "",
                {"duration": 2},
                {"tab": tab},
                {"bars": [0], "meter": [4, 4], "tempo": tempo, "notes": [(0, 1, 42)]},
            )
            self.assertEqual(d["tab_matches"], 1)
            self.assertEqual(d["tab_bars"], 0)
            self.assertEqual(d["bar_f1"], 0)
            self.assertEqual(d["tab_tempo_ok"], 0)
            self.assertEqual(d["meter_accuracy"], 0)

    def test_missed_result_and_tempo_octaves(self):
        ref = {
            "notes": [(0, 1, 50)],
            "tempo": 90,
            "meter": [4, 4],
            "chords": [(0, 2, "E:maj")],
        }
        for tempo in [None, 45, 180]:
            tab = {"tempo": tempo, "notes": [], "beatsPerBar": 3} if tempo else None
            d, _ = compute("", "", {"duration": 2, "tempo": tempo}, {"tab": tab}, ref)
            for key in (
                "tab_tempo_ok",
                "native_tempo_ok",
                "app_chord_accuracy",
                "meter_accuracy",
                "tab_recall",
            ):
                self.assertEqual(d[key], 0)

    def test_attack_diagnostic(self):
        truth = [(0, 0.2, 50, 0.5, 0), (0.01, 0.2, 57, 0.5, 0), (0.5, 0.72, 54, 0.5, 0)]
        pred = [(0.03, 0.25, 50, 0.5, 0.2, "strum")]
        self.assertEqual(gesture_recall(truth, pred, [(0, 1, "strum")]), 0.5)


if __name__ == "__main__":
    unittest.main()
