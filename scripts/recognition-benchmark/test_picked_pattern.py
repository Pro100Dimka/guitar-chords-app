import unittest

import numpy as np
from picked_pattern import cycles, lock


class PatternTests(unittest.TestCase):
    def setUp(self):
        self.template = np.zeros((12, 4))
        self.template[[0, 2, 3, 7, 9], [0, 1, 3, 2, 0]] = 1

    def test_different_phase_and_level(self):
        x = np.vstack([np.zeros((5, 4)), np.tile(self.template, (4, 1)) * 0.2])
        self.assertEqual(cycles(x, self.template), [5, 17, 29, 41])

    def test_silent_break(self):
        x = np.tile(self.template, (7, 1))
        x[36:48] = 0
        self.assertEqual(cycles(x, self.template), [0, 12, 24, 48, 60, 72])

    def test_no_repeat_or_constant_harmony(self):
        x = np.ones((48, 4))
        self.assertFalse(cycles(x, self.template))
        x[:12] = self.template
        self.assertFalse(cycles(x, self.template))

    def test_unsplit_and_absent_voice(self):
        self.assertFalse(lock({'tracks': [{}]}, np.zeros(40), np.zeros(40)))
        self.assertFalse(lock({'tracks': [{}, {}]}, np.zeros(40), None))
