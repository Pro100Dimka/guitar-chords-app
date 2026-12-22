import unittest

import numpy as np
from stroke_completion import candidates


def run(sizes, shift=0, heard=True, dead=(), muted=False):
    tune = [40 + shift, 45 + shift, 50 + shift, 55 + shift, 59 + shift, 64 + shift]
    grip = [2, 4, 4, 3, 2, 2]
    groups = {
        t: [
            {
                'midi': tune[j] + grip[j],
                'string': 6 - j,
                'fret': grip[j],
                'rhythmGrip': grip,
                'techniques': ['palmMute'] if muted else [],
                'arranged': True,
                'start': t * 0.5,
            }
            for j in range(size)
        ]
        for t, size in enumerate(sizes)
    }
    pr = np.array([[0, tune[4] + grip[4] if heard else tune[0] + grip[0]]])
    return list(candidates(groups, tune, set(dead), pr, {}, None))


class StrokeCompletionTests(unittest.TestCase):
    def test_transposed(self):
        for shift in range(-4, 5):
            self.assertEqual(
                run([3, 5, 5, 5, 5, 5], shift),
                [(0, [(3, 3, 58 + shift), (2, 2, 61 + shift)], set())],
            )

    def test_no_upper_attack(self):
        self.assertFalse(run([3, 5, 5, 5, 5, 5], heard=False))

    def test_sparse_and_unconfirmed(self):
        self.assertFalse(run([3, 2, 2, 5, 5, 5]))
        self.assertFalse(run([3] * 8))
        self.assertFalse(run([3, 5, 5, 4, 4, 4, 5]))

    def test_protect_techniques(self):
        self.assertFalse(run([3, 5, 5, 5, 5, 5], dead=[0]))
        self.assertFalse(run([3, 5, 5, 5, 5, 5], muted=True))
