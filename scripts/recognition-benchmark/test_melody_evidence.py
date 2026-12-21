import unittest

import numpy as np
from melody_evidence import fits_grid, prominence, refine, scan
from solo_contour import correct_octaves, segments


class MelodyTest(unittest.TestCase):
    def setUp(self):
        self.axis = np.arange(9) * 0.5

    def test_octave_evidence_stops_at_a_gap(self):
        p = np.full(12, 84.0)
        levels = np.ones(12)
        levels[5] = 0
        result = correct_octaves(
            p, levels, np.array([60.0, 60.0, 60.0]), np.array([0.0, 0.0, 6.0])
        )
        self.assertEqual(result[4], 60)
        self.assertEqual(result[6], 84)
        self.assertTrue((p == 84).all())

    def test_stronger_family_wins(self):
        p = np.full(9, 84.0)
        result = correct_octaves(
            p, np.ones(9), np.array([60.0, 72.0]), np.array([4.0, 10.0])
        )
        self.assertEqual(result[2], 72)

    def test_stable_half_step_and_vibrato(self):
        q = np.ones(20)
        p = np.repeat([60.0, 61.0], 10)
        self.assertEqual([n[2] for n in segments(p, q, q, q, q * 0)], [60, 61])
        self.assertEqual(
            len(list(segments(60 + 0.35 * np.sin(np.arange(20)), q, q, q, q * 0))), 1
        )

    def test_silence_and_real_rise(self):
        wave = np.zeros(16000)
        self.assertEqual(prominence(wave, 0.2, 69), (0.0, 0.0))
        wave[3200:] = np.sin(2 * np.pi * 440 * np.arange(12800) / 16000)
        for volume in (1, 0.01):
            level, gain = prominence(volume * wave, 0.2, 69)
            self.assertGreater(level, 0.9)
            self.assertGreater(gain, 2)
            self.assertLess(prominence(volume * wave, 0.5, 69)[1], 1.1)

    def test_grid(self):
        self.assertTrue(fits_grid(0.125, [0, 0.25, 0.375], self.axis))
        self.assertFalse(fits_grid(0.1, np.linspace(0, 0.45, 16), self.axis))

    def test_no_singleton_or_chord_duplicate(self):
        layer = {"waveform": np.zeros(64000), "time": np.array([0.3, 0.6, 0.9])}
        for field in ["frame", "continuous", "offset"]:
            layer[field] = np.zeros((400, 88))
        for k, p in [(30, 60), (60, 64), (90, 67)]:
            layer["waveform"][k * 160 : k * 160 + 2400] = np.sin(
                2 * np.pi * 440 * 2 ** ((p - 69) / 12) * np.arange(2400) / 16000
            )
            layer["continuous"][k, p - 21] = 0.9
            layer["frame"][k : k + 16, p - 21] = 0.9
        self.assertEqual(len(list(scan(layer, 0, self.axis, 4))), 3)
        for main, expected in [
            ([[0, 2, 43]], 3),
            ([[0, 2, 43], [0, 2, 60], [0, 2, 64]], 0),
        ]:
            rows = []
            refine(rows, [], main, [layer], self.axis, 4, ["rest"] * 2)
            self.assertEqual(len(rows), expected)

    def test_competing_excursion_preserves_two_attacks(self):
        from solo_contour import stable_candidates

        left = (0, 6, 64, 0.82, 0.5, 1.2)
        right = (12, 23, 64, 0.77, 0.5, 1.4)
        weak = (7, 11, 69, 0.48, 0.4, 0.9)
        clear = (7, 11, 69, 0.92, 0.6, 1.5)
        self.assertEqual(list(stable_candidates([left, weak, right])), [left, right])
        self.assertEqual(
            list(stable_candidates([left, clear, right])), [left, clear, right]
        )
