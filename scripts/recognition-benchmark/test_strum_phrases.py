import unittest
from copy import deepcopy

import numpy as np
from strum_phrases import review_repeats


class PhraseTests(unittest.TestCase):
    def setUp(self):
        self.clock = {'bars': []}
        self.track = {'notes': [], 'setup': {'tuning': [40, 45, 50, 55, 59, 64], 'capo': 0}}
        # An eighth-note subdivision inside a 3/4 phrase. Change key in each bar.
        for i in range(5):
            self.clock['bars'].append(
                {'tick': i * 1440, 'ticks': 1440, 'beats': [i * 1.5 + j * 0.5 for j in range(4)]}
            )
            for slot in range(6):
                if i == 2 and slot == 2:
                    continue
                t = i * 1.5 + slot * 0.25
                for s, m, f in ((6, 40, 0), (5, 47, 2)):
                    self.track['notes'].append(
                        {
                            'midi': m + i,
                            'string': s,
                            'fret': f + i,
                            'tick': i * 1440 + slot * 240,
                            'ticks': 240,
                            'start': t,
                            'end': t + 0.2,
                            'techniques': [],
                        }
                    )
        self.frames = np.zeros((750, 177))
        self.frames[:, 0] = np.arange(750) / 100
        self.strokes = np.zeros((750, 3))
        self.gaps = np.zeros((750, 88))
        self.audio = np.zeros(120000)
        self.audio[56000:56160] = np.random.default_rng(1).normal(size=160)
        self.predictions = [[3.50, 42, 3.65], [3.51, 49, 3.66]]

    def run_review(self):
        review_repeats(
            self.track,
            self.clock,
            7.5,
            self.audio,
            self.frames,
            self.predictions,
            self.strokes,
            self.gaps,
        )
        return [n for n in self.track['notes'] if n.get('phraseRepeat')]

    def test_recover_in_local_key(self):
        notes = self.run_review()
        self.assertEqual([(n['tick'], n['midi']) for n in notes], [(3360, 42), (3360, 49)])
        self.assertEqual(len(self.run_review()), 2)

    def test_no_recovery_without_attack(self):
        before = deepcopy(self.track)
        self.audio[:] = 0
        self.assertFalse(self.run_review())
        self.assertEqual(before, self.track)

    def test_muted_stroke_is_not_a_chord(self):
        self.strokes[350, 2] = 0.8
        self.assertFalse(self.run_review())

    def test_no_recovery_from_a_single_pick(self):
        self.predictions.pop()
        self.assertFalse(self.run_review())

    def test_no_phrase_consensus(self):
        self.clock['bars'] = self.clock['bars'][:3]
        self.assertFalse(self.run_review())
