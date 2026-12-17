import unittest

import numpy as np

from joint_guitar import joint_review


class JointReviewTest(unittest.TestCase):
    def setUp(self):
        self.frames = np.zeros((200, 177))
        self.frames[:, 0] = np.arange(200)/100
        self.strums = np.zeros((200, 3))
        self.pitches = np.zeros((200, 88))
        self.events = []
        for j in (20, 50, 80, 110, 140):
            self.strums[j, 0] = .9
            for midi in (45, 50):
                self.pitches[j, midi-21] = .8
                self.events.append(dict(midi=midi, start=j/100, strength=.8))
        self.pitches[80, 55-21] = .8
        self.frames[80, 55+68] = .6
        self.frames[80:86, 55-20] = .5

    def notes(self):
        result = joint_review(self.frames, self.events, self.strums, self.pitches)
        return [n['midi'] for n in result if n['start'] == .8]

    def test_agreement(self):
        self.assertEqual(self.notes(), [45, 50, 55])
        self.pitches[80, 55-21] = 0
        self.assertEqual(self.notes(), [45, 50])

    def test_picked_run(self):
        self.events = self.events[::2]
        self.assertEqual(self.notes(), [45])

    def test_transient_without_tone(self):
        self.frames[82:, 55-20] = 0
        self.assertEqual(self.notes(), [45, 50])

    def test_unreliable_pitch_detector(self):
        self.pitches[:] = 0
        self.assertEqual(self.notes(), [45, 50])
        with self.assertRaises(ValueError):
            joint_review(self.frames, self.events, self.strums, self.pitches[:-1])
