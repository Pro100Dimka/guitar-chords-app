import unittest

import numpy as np
from split_overtones import RATE, split_overtones


class SplitTests(unittest.TestCase):
    def pattern(self, intervals, level=0.1, rich=False, protected=False):
        upper = []
        lower = []
        x = np.zeros(RATE * 3)
        y = np.zeros_like(x)
        for i, gap in enumerate(intervals):
            t = 0.25 + 0.5 * i
            k = int(t * RATE)
            m = 45 + i
            n = {'start': t, 'tick': i, 'string': 1, 'techniques': [], 'midi': m + gap}
            if protected and i == 2:
                n['techniques'] = ['slide?']
            upper.append(n)
            lower.append({'start': t, 'midi': m})
            phase = 2 * np.pi * 440 * 2 ** ((m - 69) / 12) * np.arange(2400) / RATE
            y[k : k + 2400] = np.sin(phase)
            h = phase * 2 ** (gap / 12)
            x[k : k + 2400] = level * (np.sin(h) + rich * np.sin(2 * h))
        return split_overtones(upper, lower, x, y)

    def test_split_series(self):
        self.assertEqual(self.pattern([12, 19, 24, 12]), set(range(4)))

    def test_protect_duets_and_techniques(self):
        self.assertFalse(self.pattern([12] * 4))
        self.assertFalse(self.pattern([12, 19, 24, 12], level=0.6))
        self.assertFalse(self.pattern([12, 19, 24, 12], rich=True))
        self.assertFalse(self.pattern([12, 19]))
        self.assertEqual(self.pattern([12, 19, 24, 12], protected=True), {0, 3})
