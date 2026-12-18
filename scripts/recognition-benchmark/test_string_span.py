import unittest
from unittest.mock import patch

import numpy as np
from string_span import fresh, propose
from stroke_decisions import Pulse


class StringSpanTests(unittest.TestCase):
    def test_sustained_tone(self):
        t = np.arange(16000) / 16000
        y = np.sin(2 * np.pi * 220 * t)
        self.assertLess(fresh(np.stack([y, y], 1), 0.5, [57])[0], 0.01)
        y[:8000] = 0
        self.assertGreater(fresh(np.stack([y, y], 1), 0.5, [57])[0], 0.5)

    def test_short_clip(self):
        self.assertEqual(fresh(np.zeros((640, 2)), 0.01, [52, 59]).tolist(), [0, 0])

    @patch('string_span.fresh', return_value=np.ones(6))
    def test_power_chord_context(self, _):
        for offset in range(-2, 4):
            tune = [n + offset for n in [40, 45, 50, 55, 59, 64]]
            shape = [0, 2, 2, 0, 0, 0]
            g = [{'midi': tune[j] + shape[j], 'string': 6 - j} for j in range(2, 6)]
            row = Pulse(0, 1, np.zeros(88), 0)

            def choose(narrow, g=g, shape=shape, tune=tune, row=row):
                return propose(g, shape, tune, row, 2, None, narrow)

            self.assertEqual(choose(False), g)
            self.assertEqual([n['midi'] for n in choose(True)], [40 + offset, 47 + offset])
            row.pitches[20:26] = 1
            self.assertEqual(choose(True), g)

    @patch('string_span.fresh', return_value=np.ones(6))
    def test_upper_strings_need_sweep_and_polyphony(self, _):
        tune = [40, 45, 50, 55, 59, 64]
        shape = [0, 2, 2, 0, 0, 0]
        g = [{'midi': tune[j] + shape[j], 'string': 6 - j} for j in range(3)]
        for strength, poly, expected in [(0, 4, 3), (0.8, 1, 3), (0.8, 4, 5)]:
            pitches = np.zeros(88)
            pitches[19 : 19 + poly] = 1
            result = propose(g, shape, tune, Pulse(0, 1, pitches, strength), 4, None, False)
            self.assertEqual(len(result), expected)
