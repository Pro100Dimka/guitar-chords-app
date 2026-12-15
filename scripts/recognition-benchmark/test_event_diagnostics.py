"""Deterministic false/missed-onset diagnostics, not tuning to any song."""
import unittest

from diagnose_events import describe, extra_classification, nearby_classification


class TestEventDiagnostics(unittest.TestCase):
    def test_matching_preserves_official_unmodified_onset_rule(self):
        reference = [(0.1, 0.4, 52), (0.5, 0.7, 60)]
        predictions = [
            {"start": 0.11, "end": 0.39, "midi": 52},
            {"start": 0.53, "end": 0.8, "midi": 60,
             "onsetRiseEvidence": 0.42},
            {"start": 0.53, "end": 0.75, "midi": 72},
        ]
        result = describe(reference, predictions)
        self.assertEqual(result["matches"], 2)
        self.assertEqual(result["missed"], 0)
        self.assertEqual(result["extra"], 1)
        self.assertEqual(result["rise_found"], 1)
        self.assertEqual(result["rise_matched"], 1)
        self.assertAlmostEqual(result["onset_f1"], 0.8)
        self.assertEqual(result["matched_offset_late"], 1)

    def test_nearby_labels_are_diagnostics_not_additional_matches(self):
        ref = (1.0, 1.25, 52)
        for observed, expected in [
            ([(1.03, 1.2, 52)], "competing_same_pitch"),
            ([(1.11, 1.2, 52)], "same_pitch_shift_50_to_150ms"),
            ([(1.02, 1.2, 64)], "near_octave"),
            ([(1.02, 1.2, 53)], "near_semitone"),
            ([(2.0, 2.2, 52)], "no_nearby_prediction"),
        ]:
            self.assertEqual(nearby_classification(ref, observed), expected)

    def test_extra_harmonic_neighbor_is_only_a_proximity_flag(self):
        detected = (1.0, 1.25, 71)
        self.assertEqual(
            extra_classification(detected, [(1.01, 1.22, 52)]),
            "possible_harmonic_shadow",
        )
        self.assertEqual(
            extra_classification(detected, [(1.01, 1.22, 59)]),
            "possible_harmonic_shadow",
        )
        self.assertEqual(
            extra_classification(detected, [(1.01, 1.22, 70)]),
            "nearby_pitch_neighbor",
        )
        self.assertEqual(
            extra_classification(detected, [(1.01, 1.22, 71)]),
            "same_pitch_competition",
        )

    def test_duplicate_predictions_consume_at_most_one_reference(self):
        ref = [(0.1, 0.4, 52)]
        pred = [
            {"start": 0.1, "end": 0.4, "midi": 52},
            {"start": 0.1, "end": 0.4, "midi": 52}
        ]
        result = describe(ref, pred)
        self.assertEqual(result["matches"], 1)
        self.assertEqual(result["extra"], 1)
        self.assertEqual(result["missed"], 0)


if __name__ == "__main__":
    unittest.main()
