import unittest

import numpy as np
from three_way import fuse, independent


class ThreeWayTest(unittest.TestCase):
    def setUp(self):
        self.score = {
            'duration': 8,
            'tracks': [{'notes': []}],
            'clock': {'pulseTicks': 480, 'bars': [{'tick': 0, 'beats': list(range(9))}]},
        }
        self.notes = [(k / 2, 60 + k % 3, k / 2 + 0.4) for k in (1, 2, 3, 10, 11, 12)]
        self.shared = self.source(self.notes)
        self.back = self.source([(t, 45, end) for t, _, end in self.notes])

    def source(self, notes):
        gaps = np.zeros((800, 88))
        for t, m, _ in notes:
            gaps[round(t * 100), m - 21] = 0.9
        return {'gaps': gaps, 'pred': notes}

    def test_shared_lead_over_different_backing(self):
        notes = independent(self.score, [self.shared, self.back, self.shared])
        self.assertEqual(
            [(n['start'], n['midi']) for n in notes], [(t, m) for t, m, _ in self.notes]
        )
        self.assertEqual(self.score['tracks'], [{'notes': []}])

    def test_duplicate_or_unconfirmed(self):
        for sources in [
            [self.shared] * 3,
            [self.source([]), self.back, self.shared],
            [self.shared, self.back, self.source(self.notes[:3])],
        ]:
            self.assertEqual(independent(self.score, sources), [])

    def test_rhythm_owns_these_attacks(self):
        self.score['tracks'][0]['notes'] = [
            {'tick': int(t * 480), 'midi': m} for t, m, _ in self.notes
        ]
        self.assertEqual(independent(self.score, [self.shared, self.back, self.shared]), [])

    def test_refuse_misaligned(self):
        with self.assertRaises(ValueError):
            fuse(self.score, np.zeros((12, 2)), np.zeros((10, 2)), [self.shared] * 3)
