import unittest

import numpy as np
from lead_transients import brief_notes, harmonic_path


class TestTransients(unittest.TestCase):
    def test_gliding_harmonics_without_fundamental(self):
        t = np.arange(-960, 960) / 16000
        phase = 2 * np.pi * (330 * t + 75 * t * t)
        x = sum(np.sin(h * phase) for h in (2, 3, 4, 5))
        for gain in (1, 0.001):
            p, n, k = harmonic_path(x * gain, 960)
            self.assertAlmostEqual(p, 64, delta=0.3)
            self.assertGreaterEqual(n, 4)
            self.assertGreaterEqual(k, 3)
        self.assertIsNone(harmonic_path(np.sin(phase * 4), 960))

    def test_silence_and_unrelated_transient(self):
        x = np.zeros(32000)
        ratio = np.ones(100)
        existing = [(10, 15, 62, 0.8, 0.8, 1.0)]
        self.assertEqual(list(brief_notes(x, ratio, existing)), [])
        t = np.arange(1280) / 16000
        x[9600:10880] = sum(np.sin(h * 2 * np.pi * 330 * t) for h in (2, 3, 4))
        notes = list(brief_notes(x, ratio, existing))
        self.assertEqual([n[2] for n in notes], [64])
        self.assertFalse(list(brief_notes(x, ratio, existing + notes)))
        self.assertFalse(list(brief_notes(x, ratio * 0, existing)))
        self.assertFalse(list(brief_notes(x, ratio, [])))
