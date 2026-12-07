"""Focused deterministic checks for the PC rhythm experiment."""
import importlib.util
from pathlib import Path
import unittest

import numpy as np

spec = importlib.util.spec_from_file_location("rhythm", Path(__file__).with_name("analyze-local-rhythm.py"))
rhythm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rhythm)


class RhythmTests(unittest.TestCase):
    def test_actual_app_catalogue(self):
        patterns = rhythm.catalogue()
        self.assertEqual(len(patterns), 24)
        self.assertEqual(next(p for p in patterns if p["id"] == "six")["pattern"], "D-DU-UDU")
        self.assertEqual(len([p for p in patterns if p["kind"] == "picking"]), 7)

    def test_silence_has_no_recommendations(self):
        result = rhythm.analyze_samples(np.zeros(10 * rhythm.SAMPLE_RATE))
        self.assertEqual(result["status"], "insufficient_rhythmic_evidence")
        self.assertEqual(result["suggestions"], [])

    def test_short_and_invalid_audio_rejected(self):
        for samples in (np.zeros(200), np.full(80000, np.nan)):
            with self.assertRaises(ValueError):
                rhythm.onset_envelope(samples)

    def test_known_120_bpm_attacks(self):
        samples = np.zeros(20 * rhythm.SAMPLE_RATE)
        click = np.random.default_rng(4).normal(size=160) * np.exp(-np.arange(160) / 25)
        for offset in range(0, len(samples) - len(click), 4000):
            samples[offset:offset + len(click)] += click
        candidates = rhythm.tempo_candidates(rhythm.onset_envelope(samples))
        self.assertAlmostEqual(candidates[0]["bpm"], 120, delta=1)

    def test_six_mask_ranks_above_quarter_mask(self):
        envelope = np.zeros(8000)
        for i in range(320):
            if "D-DU-UDU"[i % 8] != "-":
                envelope[i * 25] = 1
        scores = {p["id"]: p["rhythmicContrast"] for p in rhythm.rank_patterns(envelope, 120, rhythm.catalogue())}
        self.assertGreater(scores["six"], scores["quarter"])

    def test_direction_is_not_falsely_distinguished(self):
        envelope = np.zeros(8000)
        envelope[::25] = 1
        scores = {p["id"]: p["rhythmicContrast"] for p in rhythm.rank_patterns(envelope, 120, rhythm.catalogue())}
        self.assertEqual(scores["eighth"], scores["rock"])
        self.assertEqual(scores["eighth"], scores["pick-eight"])


if __name__ == "__main__":
    unittest.main()
