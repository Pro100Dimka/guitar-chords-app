"""Checks for the full-length, zero-lag waveform metric."""

import math
import unittest

import numpy as np

from source_metrics import si_sdr


class SeparationMetrics(unittest.TestCase):
    def test_gain_offset_and_residual(self):
        y = np.array([1, 1, -1, -1])
        noise = np.array([1, -1, 1, -1])
        self.assertAlmostEqual(si_sdr(y + noise, y), 0.0)
        self.assertAlmostEqual(si_sdr(2 * y + noise, y), 20 * math.log10(2))
        self.assertAlmostEqual(si_sdr(-3 * (2 * y + noise) + 23, y), 20 * math.log10(2))
        self.assertEqual(si_sdr(y, y), math.inf)

    def test_no_best_lag_or_ignored_failures(self):
        y = np.array([1, 1, -1, -1])
        self.assertEqual(si_sdr(np.roll(y, 1), y), -math.inf)
        self.assertEqual(si_sdr(y * 0, y), -math.inf)
        with self.assertRaises(ValueError):
            si_sdr(y[1:], y)
        with self.assertRaises(ValueError):
            si_sdr(y, y * 0)


if __name__ == "__main__":
    unittest.main()
