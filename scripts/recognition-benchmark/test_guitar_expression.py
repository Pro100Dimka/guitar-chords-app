import unittest
from types import SimpleNamespace

import numpy as np
from chord_performance import check_plan, distinct_lines, voice_plan
from guitar_expression import contour


class ExpressionTest(unittest.TestCase):
    def test_palm_mute_envelope_is_gain_invariant(self):
        from phrase_articulation import palm_mutes

        rate = 16000
        t = np.arange(rate // 4) / rate
        stroke = sum(np.sin(2 * np.pi * k * 110 * t) / k for k in range(1, 12))
        audio = np.tile(stroke * np.exp(-t / 0.075), 16)
        times = np.arange(16) / 4
        for gain in (0.02, 1.0):
            self.assertTrue(palm_mutes(audio * gain, rate, times).all())
            self.assertFalse(palm_mutes(np.tile(stroke, 16) * gain, rate, times).any())

    def test_both_staves_can_strum_or_pick(self):
        bars = [{"ticks": 1920}] * 2
        notes = [{"tick": 0}] * 3 + [{"tick": 1920}]
        check_plan([notes, notes], bars, ["strum", "pick"], ["strum", "pick"])
        with self.assertRaises(ValueError):
            check_plan([notes, notes], bars, ["strum", "pick"], ["pick", "strum"])

    def test_moving_layer_survives_shared_timing_but_echo_does_not(self):
        times = np.arange(5) * 0.2
        ds = [{"time": times, "strum": [False] * 5}] * 2

        def sequence(ids):
            return [
                SimpleNamespace(time=t, score=np.eye(88)[j])
                for t, j in zip(times, ids, strict=True)
            ]

        low = sequence([20] * 5)
        rows = [(g, 0, i) for i, g in enumerate(low)]
        self.assertEqual(len(distinct_lines([low, low], ds, rows, [])), 0)
        high = sequence([42, 43, 45, 43, 42])
        self.assertEqual(len(distinct_lines([low, high], ds, rows, [])), 5)

    def test_independent_modes(self):
        ds = [{"bars": [0] * 4, "pick": [False] * 4}]

        def mode(keys):
            score = np.zeros(88)
            score[keys] = 1
            g = SimpleNamespace(onset=score, score=score)
            return voice_plan(
                [(SimpleNamespace(**vars(g), time=j * 0.25), 0, j) for j in range(4)],
                ds,
                1,
            )[1]

        self.assertEqual(mode([19, 26, 31]), ["strum"])
        self.assertEqual(mode([43]), ["pick"])

    def test_pitch_contour_tracks_periodic_modulation(self):
        time = np.arange(16000) / 16000
        freq = 440 * 2 ** (0.4 * np.sin(2 * np.pi * 5 * time) / 12)
        path = contour(np.sin(2 * np.pi * np.cumsum(freq) / 16000), 69)
        self.assertGreater(np.ptp(path), 0.5)
        self.assertLess(np.ptp(path), 1)
        self.assertLess(np.ptp(contour(np.sin(2 * np.pi * 440 * time), 69)), 0.05)
