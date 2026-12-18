import unittest

import numpy as np
from drive_attacks import candidates, fading
from stroke_decisions import Pulse


class DriveAttackTest(unittest.TestCase):
    def setUp(self):
        self.groups = {}
        self.bars = []
        for bar in range(4):
            rows = [Pulse(bar * 8 + j, j / 8, np.zeros(88), 0) for j in range(8)]
            hits = np.arange(8) % 2 == 0
            for row in rows[::2]:
                self.groups[row.tick] = self.chord([45, 52, 57])
            self.bars.append((rows, hits, np.ones(8), [set() for r in rows], 400))

    @staticmethod
    def chord(pitches):
        return [{'midi': m, 'techniques': []} for m in pitches]

    def edits(self):
        return [(r.tick, add) for r, add in candidates(self.groups, self.bars, 1, np.zeros(16000))]

    def test_transition_needs_local_attack_and_distinct_grips(self):
        _, _, flux, votes, _ = self.bars[1]
        self.groups[16] = self.chord([40, 47, 52])
        self.groups[18] = self.chord([40, 47, 52])
        self.assertFalse(self.edits())
        votes[7].add(52)
        self.assertFalse(self.edits())
        votes[7].add(45)
        self.assertEqual(self.edits(), [(15, True)])
        flux[7] = 0.1
        self.assertFalse(self.edits())
        flux[7] = 1
        self.groups[14][0]['techniques'] = ['palmMute']
        self.assertFalse(self.edits())

    def test_reject_weak_echo_but_preserve_sweep(self):
        rows, hits, flux, _, _ = self.bars[1]
        self.groups[11] = self.chord([45, 52, 57])
        hits[3] = True
        flux[3] = 0.2
        self.assertEqual(self.edits(), [(11, False)])
        rows[3] = Pulse(11, 0.375, np.zeros(88), 0.8)
        self.assertFalse(self.edits())

    def test_no_fade_in_silence_or_new_pick(self):
        x = np.zeros(16000)
        self.assertFalse(fading(x, 0.5, 400))
        x[8000] = 1
        self.assertFalse(fading(x, 0.5, 400))
        x[8000] = 0
        x[7400] = 1
        self.assertTrue(fading(x, 0.5, 400))
