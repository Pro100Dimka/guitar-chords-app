import unittest

import numpy as np
from phrase_grips import consensus, refinger
from stroke_decisions import Pulse


def chord(root, size):
    return [
        {
            'midi': root + j * 5,
            'arranged': True,
            'techniques': [],
            'string': 6 - j,
            'fret': root - 40,
            'start': 1,
            'end': 2,
            'tick': 8,
            'ticks': 4,
        }
        for j in range(size)
    ]


class PhraseGripsTests(unittest.TestCase):
    def test_recurrent_context_across_transpositions(self):
        for root in (40, 42, 45):
            for length in (3, 4):
                groups = {
                    t + offset: chord(root, length if t == 8 and offset == 0 else 4)
                    for t in (8, 32, 56)
                    for offset in (-4, 0, 4)
                }
                rows = {8: Pulse(8, 1, np.ones(88), 0.9)}
                edits = list(consensus(groups, rows, 4, set()))
                self.assertEqual(len(edits), int(length == 3))
                self.assertFalse(list(consensus(groups, rows, 4, {8})))
                groups[8][0]['techniques'] = ['palmMute']
                self.assertFalse(list(consensus(groups, rows, 4, set())))

    def test_no_vote_from_isolated_match(self):
        groups = {t: chord(40, 3 if t == 8 else 4) for t in (8, 32, 56)}
        self.assertFalse(list(consensus(groups, {8: Pulse(8, 1, np.ones(88), 0.9)}, 4, set())))

    def test_protect_other_part_and_sustained_string(self):
        g = chord(40, 3)
        peer = chord(40, 4)
        self.assertIsNone(refinger({8: g}, g, peer, {(8, 55)}))
        held = peer[-1].copy()
        held.update(tick=6, start=0.5)
        self.assertIsNone(refinger({8: g, 6: [held]}, g, peer, set()))
        self.assertEqual(len(refinger({8: g}, g, peer, set())), 4)
