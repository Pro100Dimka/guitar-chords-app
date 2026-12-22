import unittest
from unittest.mock import patch

import numpy as np
from phrase_evidence import neighbours, playable, proposals, prune, scale
from stroke_decisions import Pulse


class PhraseTest(unittest.TestCase):
    def test_all_keys_and_ambiguous_material(self):
        for shift in range(12):
            seq = [60 + shift + i for i in (0, 2, 4, 5, 7, 9, 11)] * 8
            self.assertEqual(
                scale(np.array([[j, m, j + 0.25] for j, m in enumerate(seq)])),
                {m % 12 for m in seq},
            )
        self.assertIsNone(scale(np.array([[j, j % 12, j + 0.2] for j in range(72)])))

    def test_chromatic_and_technique_protection(self):
        allowed = {0, 2, 4, 5, 7, 9, 11}
        group = [
            {'midi': m, 'start': 1.0, 'tick': 4, 'techniques': [], 'fret': 4} for m in (60, 66)
        ]
        pr = np.array([[1.0, m, 1.1] for m in [60, 64, 67, 72]])
        gaps = np.zeros((200, 88))

        def check():
            return prune(group, allowed, pr, gaps, set(), 0)

        self.assertEqual(check()[1]['midi'], 67)
        gaps[100, 45] = 0.7
        self.assertEqual(check(), group)
        gaps.fill(0)
        pr[0, 1] = 66
        self.assertEqual(check(), group)
        pr[0, 1] = 60
        group[1]['techniques'] = ['bend']
        self.assertEqual(check(), group)

    def test_hold_blocks_stretch(self):
        hold = {'start': 0, 'end': 2, 'string': 5, 'fret': 1}
        change = {'start': 1, 'end': 3, 'string': 2, 'fret': 8}
        self.assertFalse(playable({0: [hold]}, [], [change], [change]))
        hold['end'] = 1
        self.assertTrue(playable({0: [hold]}, [], [change], [change]))

    def test_silence_has_no_evidence(self):
        bars = [[Pulse(j, j * 2, np.zeros(88), 0)] for j in range(6)]
        self.assertFalse(list(neighbours(np.zeros((176000, 2)), bars)))

    @patch('phrase_evidence.neighbours')
    def test_repeat_alone_does_not_create_attack(self, near):
        near.return_value = [(1, [3, 4, 5, 6], np.ones(4))]
        bar = [Pulse(j, 1 + j * 0.1, np.zeros(88), 0) for j in range(7)]
        groups = {
            j: [{'midi': m, 'techniques': []} for m in [40, 47, 52, 56]] for j in (0, 2, 3, 4, 5, 6)
        }

        def check():
            return list(proposals(np.zeros((48000, 2)), [bar], groups, 1))

        self.assertEqual(check(), [])
        bar[1].pitches[19] = 0.6
        self.assertEqual(check()[0][1], {40, 47, 52, 56})
        groups[0][0]['techniques'] = ['palmMute']
        self.assertEqual(check(), [])
