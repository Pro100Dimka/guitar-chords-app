import unittest

import numpy as np
from phrase_residual import contour, lead_events, runs, suppress_doubled_bass
from playable_preview import Attack


class TestResidual(unittest.TestCase):
    def test_no_melody_from_silence_or_single_overtone(self):
        self.assertEqual(list(runs(np.zeros((210000, 2), dtype="f"))), [])
        mag = np.zeros((65, 1025))
        mag[:, 113] = 1
        _, score = contour(mag, mag, np.ones(65))
        self.assertFalse(score.any())

    def test_weak_fundamental(self):
        mag = np.zeros((65, 1025))
        for h in (3, 4, 5, 6):
            mag[:, round(220 * h * 2048 / 16000)] = 1
        pitch, score = contour(mag, mag, np.ones(65))
        self.assertTrue((abs(pitch - 57) <= 0.5).all())
        self.assertTrue((score > 3).all())

    def test_missing_audio(self):
        self.assertEqual(lead_events(None, [], [], 4, [], [], []), ([], []))

    def test_require_held_pitch_and_duplicated_grip(self):
        rows = []
        for t, p in [(1.0, 67), (1.2, 48), (1.4, 66)]:
            rows.append((Attack(t, None, None, None, [(t, t + 0.12, p, 0.5)]), 0, 0))
        main = [(1.2, 1.5, p) for p in [48, 52, 55]]
        confirmed = [(1.1, 1.31, 67)]
        suppress_doubled_bass(rows, main, [])
        self.assertEqual(len(rows), 3)
        suppress_doubled_bass(rows, main[1:], confirmed)
        self.assertEqual(len(rows), 3)
        suppress_doubled_bass(rows, main, confirmed)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0][0].notes[0][1], 1.31)
