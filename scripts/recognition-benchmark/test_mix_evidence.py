import unittest

import numpy as np
from fretboard import RATE
from mix_evidence import channels, clusters, decode, features, reinforce


class MixTest(unittest.TestCase):
    def test_channels_and_phase(self):
        left = np.sin(2 * np.pi * 440 * np.arange(RATE) / RATE)
        left[: RATE // 2] = 0
        st = np.stack((left, -left), axis=1)
        mid, side, _, _ = channels(st)
        self.assertFalse(mid.any())
        np.testing.assert_allclose(side, left)
        rows = clusters([[], [(0.5, 69, 0.9)], [], [], [(0.51, 69, 0.91)]])
        empty = np.zeros_like(st)
        values = features(rows, st, empty, st, empty)
        self.assertGreater(values[0, 1], 0.95)
        self.assertEqual(values[0, 0], 0)

    def test_never_seed_from_stem_or_chain_repeats(self):
        rows = clusters([[(1, 60, 1.2), (1.1, 60, 1.3)], [(1.05, 60, 1.18)], [], [], [(1, 64, 2)]])
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[:, 1].tolist(), [60, 60])
        self.assertEqual(
            decode(rows, np.array([[0.8, 0.05, 0.05, 0.8, 3], [0.4, 0.45, 0.1, 0.8, 3]]))[1], []
        )

    def test_backing_and_ambiguous_roles(self):
        rows = clusters([[(1, 60, 1.2)]] * 5)
        for evidence in [[0.1, 0.6, 0.8, 0.9, 3], [0.6, 0.5, 0.1, 0.9, 3], [0.5, 0.1, 0.1, 0, 3]]:
            self.assertEqual(decode(rows, [evidence]), [[], []])
        self.assertEqual(len(decode(rows, [[0.1, 0.6, 0.1, 0.8, 3]])[1]), 1)

    def test_complete_local_shape_only_once(self):
        parts = [[(0, 0, 45), (0, 0, 52), (0, 48, 45)]]
        rows = clusters([[(1, 52, 1.2), (1, 59, 1.2), (1, 45, 1.2)]] * 5)
        grid = {'bars': [{'beats': [0, 1, 2]}]}
        additions = reinforce(parts, rows, [[0.7, 0.1, 0.1, 0.8, 3]] * 3, grid)
        self.assertEqual(additions, [[(0, 48, 52)]])
        self.assertEqual(len(parts[0]), 3)
