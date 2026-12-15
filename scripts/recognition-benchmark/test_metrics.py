"""Checks against small hand-counted cases. No reference recordings required."""

import unittest

from evaluate import (
    chord_key,
    compare_bar_lines,
    compare_tracks,
    compute,
    gesture_recall,
    interval_accuracy,
    note_stats,
    tempo_hit,
    to_music,
)
from local_tempo import overlap, playback_tempi
from route_overlap import marginal


class TestMetrics(unittest.TestCase):
    def test_inclusive_tempo_tolerance(self):
        for value in (147, 153):
            self.assertEqual(tempo_hit(value, 150), 1)
        for value in (None, 146.999, 153.001, 75, 300):
            self.assertEqual(tempo_hit(value, 150), 0)

    def test_extra_route_cannot_reclaim_an_already_matched_reference(self):
        truth = [(0.04, 0.20, 40), (0.10, 0.25, 45)]
        base = [(0.00, 0.20, 40, 0)]
        second = [(0.08, 0.2, 40, 0), (0.09, 0.2, 45, 1)]
        self.assertEqual(
            [(shared, hit) for _, shared, hit in marginal(truth, base, second)],
            [(False, False), (False, True)],
        )

    def test_local_tempo_counts_missing_time_and_half_speed_as_errors(self):
        ref = [(0, 2, 120), (2, 3, 60)]
        tab = {
            "tempo": 120,
            "grid": [
                {"beats": [0.25, 0.5, 0.75, 1.0], "denominator": 8},
                {"beats": [1, 2, 3], "denominator": 4},
            ],
        }
        spans = playback_tempi(tab, 3)
        results = list(overlap(ref, spans))
        self.assertEqual(results[0]["accuracy"], 0.375)
        self.assertEqual(results[0]["covered_s"], 1.75)
        self.assertEqual(results[1]["accuracy"], 1)
        self.assertFalse(playback_tempi({**tab, "unmetered": True}, 3))
        self.assertEqual(next(overlap(ref, []))["accuracy"], 0)

    def test_local_tempo_follows_saved_speed(self):
        tab = {
            "tempo": 80,
            "sourceTempo": 120,
            "grid": [{"beats": [0.5, 1, 1.5], "denominator": 4}],
        }
        spans = playback_tempi(tab, 2)
        self.assertEqual(spans, [(0.5, 1.25, 80), (1.25, 2.0, 80)])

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

    def test_bar_count_alone_does_not_imply_aligned_downbeats(self):
        data, lines = compare_bar_lines([0, 2, 4], [0.02, 2.09, 3.95])
        self.assertEqual(data["bar_exact"], 1)
        self.assertEqual(data["bar_matches"], 2)
        self.assertEqual(data["bar_missed"], 1)
        self.assertEqual(data["bar_extra"], 1)
        self.assertEqual(data["bar_all_correct"], 0)
        self.assertEqual(
            [x["status"] for x in lines], ["match", "missed", "match", "extra"]
        )
        self.assertAlmostEqual(lines[2]["error_ms"], -50)

    def test_one_guitar_cannot_be_used_to_score_two_simultaneous_parts(self):
        truth = [(0, 0.25, 50, 0.5, 3), (0, 0.25, 55, 0.5, 6)]
        pred = [[0, 0.25, p, 0.5, 0.25, None, 0] for p in [50, 55]]
        data, tracks = compare_tracks(truth, pred)
        self.assertEqual(data["track_recall"], 0.5)
        self.assertEqual(len(tracks), 2)
        self.assertEqual(sum(t["missed"] for t in tracks), 1)
        pred[0][6] = 4
        self.assertEqual(compare_tracks(truth, pred)[0]["track_f1"], 1)
        self.assertEqual(compare_tracks(truth, [])[0]["track_f1"], 0)

    def test_measured_played_and_written_length_are_independent(self):
        raw = {"duration": 3, "tempo": 120}
        ref = {"notes": [(0, 0.16, 42, 0.5, 0)]}
        tab = {
            "tempo": 120,
            "beatsPerBar": 4,
            "notes": [
                {
                    "tick": 0,
                    "duration": 12,
                    "string": 0,
                    "fret": 2,
                    "attackSeconds": 0,
                    "soundingSeconds": 0.16,
                }
            ],
        }
        d, _ = compute("", "", raw, {"tab": tab, "reopened": tab}, ref)
        self.assertEqual(d["tab_physical_duration_recall"], 1)
        self.assertEqual(d["tab_notated_duration_recall"], 1)
        self.assertEqual(d["tab_duration_recall"], 0)
        self.assertEqual(d["reopen_timing_exact"], 1)

    def test_save_speed_drift_survives_exclusion_of_technical_meter(self):
        raw = {"duration": 6, "tempo": None}
        ref = {"notes": [(4, 5, 45)], "bars": [0, 4], "tempo": 60}
        tab = {
            "tempo": 60,
            "unmetered": True,
            "beatsPerBar": 4,
            "notes": [{"tick": 96, "duration": 24, "string": 1, "fret": 0}],
        }
        d, _ = compute("", "", raw, {"tab": tab, "reopened": {**tab, "tempo": 80}}, ref)
        self.assertEqual(d["tab_matches"], 1)
        self.assertEqual(d["reopened_matches"], 0)
        self.assertEqual(d["reopened_missed"], 1)
        self.assertEqual(d["reopened_extra"], 1)
        self.assertEqual(d["reopen_changed_notes"], 1)
        self.assertEqual(d["reopen_max_drift_ms"], 1250)
        self.assertEqual(d["reopened_bar_f1"], 0)


if __name__ == "__main__":
    unittest.main()
