import unittest

import numpy as np

from strum_fusion import review


class StrumReviewTest(unittest.TestCase):
    def setUp(self):
        self.frames = np.zeros((200, 156))
        self.frames[:, 0] = np.arange(200)/100
        self.scores = np.zeros((200, 3))
        self.scores[[20, 50, 80, 110, 140], 0] = .9
        self.events = [dict(start=t, midi=p, strength=.6)
                       for t in (.2, .5, 1.1, 1.4) for p in (45, 50)]

    def test_no_chord_copy(self):
        self.assertEqual(review(self.scores, self.frames, self.events), self.events)
        self.frames[80, 45+68] = .6
        self.frames[80:86, 45-20] = .5
        notes = review(self.scores, self.frames, self.events)
        self.assertEqual([n['midi'] for n in notes if n['start'] == .8], [45])

    def test_protect_picks_and_independent_partials(self):
        picks = self.events[::2]
        self.assertEqual(review(self.scores, self.frames, picks), picks)
        weak = dict(start=.65, midi=50, strength=.4)
        self.assertEqual(review(self.scores, self.frames, self.events+[weak]), self.events)
        weak['independentPartials'] = True
        self.assertIn(weak, review(self.scores, self.frames, self.events+[weak]))
        self.scores[:] = 0
        self.assertEqual(review(self.scores, self.frames, self.events), self.events)
