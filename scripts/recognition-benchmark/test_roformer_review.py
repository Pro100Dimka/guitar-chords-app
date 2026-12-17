import unittest
from copy import deepcopy

import numpy as np
from roformer_review import backtrack, confirm_lead, review


class LeadReviewTests(unittest.TestCase):
    def test_skip_does_not_shift_preceding_pitch(self):
        path = [[0, 0], [1, 0], [1, 0]]
        # A missing or locked middle note must not bypass its predecessor link.
        self.assertEqual([(j, k) for j, k in backtrack(path, 0) if j != 1], [(2, 0), (0, 0)])

    def setUp(self):
        self.note = {'start': 1.0, 'tick': 480, 'midi': 55, 'string': 3, 'fret': 0}
        self.score = {
            'tracks': [
                {'notes': [{'tick': 480, 'midi': 48}]},
                {'notes': [self.note], 'setup': {'tuning': [40, 45, 50, 55, 59, 64], 'capo': 0}},
            ]
        }
        gaps = np.zeros((200, 88))
        gaps[100, 57 - 21] = 0.75
        self.support = {'gaps': gaps, 'pred': np.array([[1.0, 57, 1.3]])}

    def test_same_onset_three_signals(self):
        rhythm = deepcopy(self.score['tracks'][0])
        self.assertEqual(confirm_lead(self.score, *[self.support] * 3), [(480, 55, 57)])
        self.assertEqual(self.note, {'start': 1.0, 'tick': 480, 'midi': 57, 'string': 3, 'fret': 2})
        self.assertEqual(rhythm, self.score['tracks'][0])

    def test_no_vote_from_another_attack_or_duplicate_guitar(self):
        late = dict(self.support, pred=np.array([[1.25, 57, 1.5]]))
        self.assertFalse(confirm_lead(self.score, self.support, late, self.support))
        self.score['tracks'][0]['notes'][0]['midi'] = 57
        self.assertFalse(confirm_lead(self.score, *[self.support] * 3))

    def test_existing_lead_support_vetoes_change(self):
        both = dict(self.support, pred=np.array([[1.0, 55, 1.4], [1.0, 57, 1.3]]))
        self.assertFalse(confirm_lead(self.score, both, self.support, self.support))

    def test_never_invent_a_second_track(self):
        self.score['tracks'].pop()
        original = deepcopy(self.score)
        review(self.score, None, None, None, None, None)
        self.assertEqual(self.score, original)
