import unittest

import numpy as np
from harmonic_phrase import PITCHES, RATE, best_path, harmonic_frames, review, salience


class HarmonicTests(unittest.TestCase):
    def test_missing_fundamental(self):
        t = np.arange(RATE) / RATE
        signal = sum(np.sin(2 * np.pi * 220 * h * t) for h in (2, 3, 4, 5, 6))
        signal[: RATE // 2] = 0
        stereo = np.column_stack([signal, -signal])
        result = harmonic_frames(stereo, stereo, [0.5])
        self.assertEqual(PITCHES[salience(result[0, 0]).argmax()], 57)

    def test_even_only(self):
        self.assertEqual(salience(np.array([0, 2, 0, 2, 0, 2, 0, 2])), 0)

    def test_path_looks_ahead(self):
        rows = [[(60, 2, 1, 1.1), (60, 3, 5, 1.0)], [(61, 3, 6, 1.0)]]
        self.assertEqual(best_path(rows)[0][2], 5)

    def test_unison_requires_opt_in_and_audio(self):
        data = np.zeros((80, 3, len(PITCHES), 8))
        events = {
            i * 24 + k * 2: m for i in range(3) for k, m in enumerate([60, 64, 57, 59, 60, 62])
        }
        del events[4]
        rhythm = [(4, 57)]
        self.assertFalse(review(data, events, rhythm, audition_unisons=True))
        data[4, :, 17, 1:5] = 1
        self.assertFalse(review(data, events, rhythm))
        self.assertEqual(review(data, events, rhythm, audition_unisons=True)[0][:3], (4, None, 57))
        self.assertNotIn(4, events)
        self.assertEqual(rhythm, [(4, 57)])
