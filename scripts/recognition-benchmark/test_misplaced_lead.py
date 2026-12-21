import unittest

import numpy as np
from misplaced_lead import KEYS, confirm, contour, proposals, reserve, unusual


class TestDisplaced(unittest.TestCase):
    def test_connected_tone_stops_at_silence_leap_or_attack(self):
        from misplaced_lead import follow_tail

        k = np.searchsorted(KEYS, [60, 60, 60.5, 61, 61.5, 62, 62, 65])
        valid = np.ones(len(k), bool)
        notes = [(0.05, 0.13, 60, 0.7)]
        self.assertAlmostEqual(follow_tail(notes, k, valid)[0][1], 0.33)
        joined = notes + [(0.21, 0.29, 62, 0.6)]
        result = follow_tail(joined, k, valid)
        self.assertEqual(len(result), 2)
        self.assertAlmostEqual(result[0][1], 0.21)
        valid[3] = False
        self.assertAlmostEqual(follow_tail(notes, k, valid)[0][1], 0.17)

    def test_silence(self):
        idx, valid = contour(np.zeros(16000, dtype="f"))
        self.assertFalse(valid.any())
        self.assertFalse(proposals(np.zeros(16000), idx, valid, np.ones_like(valid)))

    def test_pitch_shift_without_changed_timbre(self):
        k = np.repeat([40, 100], 600)
        self.assertFalse(unusual(k, np.ones(len(k), bool), np.ones((100, 10))).any())

    def test_voice_alone_cannot_trigger(self):
        t = np.arange(16000 * 3) / 16000
        pitch = np.repeat([62, 67, 65, 69], 12000)
        phase = (2 * np.pi * 440 / 16000 * 2 ** ((pitch - 69) / 12)).cumsum()
        v = (np.sin(phase) + 0.6 * np.sin(2 * phase) + 0.4 * np.sin(3 * phase)).astype(
            "f"
        )
        idx, valid = contour(v)
        self.assertLess(np.median(abs(KEYS[idx] - pitch[800::640][: len(idx)])), 0.51)
        cand = proposals(v, idx, valid, np.ones_like(valid))
        self.assertGreaterEqual(len(cand), 3)
        self.assertFalse(confirm(np.zeros_like(t), cand))
        self.assertGreaterEqual(len(confirm(v, cand)), 3)
        self.assertEqual(confirm(v, cand), confirm(v * 0.025, cand))

    def test_route_preserves_others_and_unique_attacks(self):
        lead = [(1.0, 1.5, 69, 0.75), (1.6, 2.0, 71, 0.75)]
        outside = (4.0, 4.5, 64, 0.5)
        inner = (1.1, 1.4, 55, 0.5)
        low, high = reserve(
            [[(1.02, 1.2, 69, 0.6)], [inner, outside]], lead, (40, 45, 50, 55, 59, 64)
        )
        self.assertEqual(low, [inner])
        self.assertEqual(high, [*lead, outside])
