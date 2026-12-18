import unittest
from copy import deepcopy
from unittest.mock import patch

import numpy as np
from fretboard import STANDARD
from full_strum import progression, review


class FullStrumTests(unittest.TestCase):
    def test_ignore_single_outlying_strike(self):
        rows = np.array([[4, 0], [4, 0], [0, 2], [4, 0], [4, 0]])
        self.assertEqual(progression(rows, [1] * 5), [0] * 5)

    def test_sustained_change(self):
        rows = np.array([[4, 0], [4, 0], [0, 4], [0, 4]])
        self.assertEqual(progression(rows, [2] * 4), [0, 0, 1, 1])

    def test_chord_size_independent_of_detected_strings(self):
        ns = [
            {
                'tick': i * 480,
                'ticks': 480,
                'start': i * 0.5,
                'end': i * 0.5 + 0.4,
                'techniques': [],
                'midi': m,
            }
            for i, h in enumerate([[40, 47], [40, 47, 52], [47, 52]])
            for m in h
        ]
        tr = {'notes': ns, 'setup': {'tuning': list(STANDARD), 'capo': 0}}
        score = {
            'tracks': [{'notes': [], 'setup': tr['setup'], 'bars': [{'notes': []}]}, tr],
            'clock': {
                'pulseTicks': 480,
                'bars': [{'tick': 0, 'ticks': 1920, 'beats': [0, 0.5, 1, 1.5, 2]}],
            },
            'duration': 2,
        }
        with patch('full_strum.sequence', return_value=[16, 16, 16]):
            self.assertEqual(review(score, None, None, np.zeros((200, 24)), True), 3)
        result = score['tracks'][1]['notes']
        self.assertEqual(len(result), 18)
        self.assertEqual({n['tick'] for n in result}, {0, 480, 960})
        self.assertEqual({n['midi'] for n in result}, {40, 47, 52, 55, 59, 64})

    def test_mixed_track_without_strum_evidence_is_preserved(self):
        tr = {
            'notes': [{'tick': 0, 'techniques': []}, {'tick': 0, 'techniques': []}],
            'setup': {'tuning': list(STANDARD), 'capo': 0},
        }
        score = {'tracks': [tr], 'clock': {'pulseTicks': 480}}
        before = deepcopy(score)
        self.assertEqual(review(score, None, None, np.zeros((200, 24)), False), 0)
        self.assertEqual(before, score)
