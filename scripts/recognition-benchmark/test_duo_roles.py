import unittest

import numpy as np
from duo_roles import fading_entry, review


class DuoTest(unittest.TestCase):
    def setUp(self):
        self.votes = np.zeros((128, 4))
        self.onset = np.zeros(88)
        self.votes[55] = (1, 1, 0, 1)

    def test_fading_backing_or_unconfirmed_pitch(self):
        for note in (55, 67):
            self.assertTrue(fading_entry(note, self.votes, self.onset, 1, 0.5))

    def test_preserve_new_attack_or_independent_note(self):
        self.assertFalse(fading_entry(55, self.votes, self.onset, 1, 2))
        self.votes[55, 3] = 0
        self.assertFalse(fading_entry(55, self.votes, self.onset, 1, 0.5))
        self.onset[72 - 21] = 0.8
        self.assertFalse(fading_entry(67, self.votes, self.onset, 1, 0.5))
        self.votes[72, 2] = 1
        self.assertFalse(fading_entry(67, self.votes, self.onset * 0, 1, 0.5))

    def test_no_invented_track(self):
        score = {'tracks': [{'notes': []}], 'clock': {'pulseTicks': 480}}
        review(score, None, None, None, None, None, None, None)
        self.assertEqual(score['tracks'], [{'notes': []}])
