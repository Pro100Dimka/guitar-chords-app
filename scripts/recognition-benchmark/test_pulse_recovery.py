import unittest
from unittest.mock import patch

import numpy as np
from pulse_recovery import proposals, review
from stroke_decisions import Pulse


class PulseRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.rows = [Pulse(i, 0.25 + i * 0.125, np.zeros(88), 0) for i in range(32)]
        self.bars = [self.rows[:16], self.rows[16:]]
        self.x = np.zeros(72000)
        self.pr = np.array([[1.25, 40], [1.25, 47]])
        self.groups = {i: self.chord(40) for i in range(0, 16, 2) if i != 8}

    @staticmethod
    def chord(m):
        return [{'midi': m + d, 'arranged': True} for d in (0, 7, 12)]

    def ticks(self):
        for t, g in self.groups.items():
            for n in g:
                n['tick'] = t
        return [r.tick for r, _, _ in proposals(self.bars, self.groups, 1, self.x, self.pr)]

    def test_no_evidence_no_fill(self):
        self.assertEqual(self.ticks(), [])

    @patch('pulse_recovery.impact', return_value=2)
    def test_bass_attack_required(self, _):
        self.assertEqual(self.ticks(), [8])
        self.pr[:, 1] += 12
        self.assertEqual(self.ticks(), [])

    @patch('pulse_recovery.impact', return_value=2)
    @patch('pulse_recovery.fresh', return_value=np.ones(3))
    def test_pickup_requires_change(self, fresh, impact):
        self.groups[8] = self.chord(40)
        self.groups[16] = self.chord(40)
        self.assertEqual(self.ticks(), [])
        self.groups[16] = self.chord(45)
        self.assertEqual(self.ticks(), [15])
        fresh.return_value = np.zeros(3)
        self.assertEqual(self.ticks(), [])

    @patch('pulse_recovery.proposals')
    def test_muted_or_occupied_strokes_are_not_replaced(self, proposal):
        source = [{'tick': 6, 'midi': 40, 'string': 6, 'fret': 0, 'techniques': []}]
        proposal.return_value = [(self.rows[8], source, 2)]
        score = {
            'clock': {'pulseTicks': 4, 'bars': [{'tick': 0, 'beats': [0.25, 0.75, 1.25, 1.75]}]},
            'tracks': [{'notes': source, 'deadStrokes': [8]}, {'notes': []}],
        }
        for dead in (True, False):
            if not dead:
                score['tracks'][0]['deadStrokes'] = []
                score['tracks'][1]['notes'] = [{'tick': 8, 'midi': 40}]
            self.assertEqual(
                review(score, 0, self.x[:, None], np.zeros((200, 88)), np.zeros((200, 3)), self.pr),
                0,
            )
