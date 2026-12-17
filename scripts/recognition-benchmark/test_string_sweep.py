import unittest

from string_sweep import grip_path, positions, sweep


class SweepTest(unittest.TestCase):
    tuning = (40, 45, 50, 55, 59, 64)

    def test_partial_stroke_preserves_grip(self):
        full = {40: 1., 47: 1., 52: 1., 56: 1., 59: 1., 64: 1.}
        partial = {56: 1., 59: 1.}
        path = grip_path([full, full, partial, full], self.tuning, 0)
        self.assertEqual(path, [(0, 2, 2, 1, 0, 0)]*4)

    def test_change_is_allowed(self):
        a = {40: 1., 47: 1., 52: 1., 56: 1., 59: 1., 64: 1.}
        b = {43: 1., 47: 1., 50: 1., 55: 1., 62: 1., 67: 1.}
        path = grip_path([a]*4+[b]*4, self.tuning, 0)
        self.assertNotEqual(path[0], path[-1])

    def test_capo_and_impossible_grip(self):
        self.assertFalse(positions((40, 41), self.tuning, 0))
        self.assertFalse(positions((40, 47), self.tuning, 2))

    def test_partial_contact_and_mute(self):
        self.assertEqual(sweep({0: -.3, 1: -.3, 2: .6, 3: -.25, 4: .6}, -1), (2, 4))
        self.assertEqual(sweep({0: .6, 1: .6, 2: -.4, 3: -.3}, 1), (0, 1))
        self.assertEqual(sweep({}, 0), ())
