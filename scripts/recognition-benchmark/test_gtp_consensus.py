import unittest

import numpy as np

from consensus_review import review_track


class ConsensusTests(unittest.TestCase):
    def setUp(self):
        self.gaps = np.zeros((300, 88))
        self.strokes = np.zeros((300, 3))
        self.notes, self.predictions = [], []
        for j in (20, 60, 100, 140, 180):
            self.strokes[j, 0] = .8
            for string, midi in [(6, 40), (5, 45), (4, 50)]:
                self.gaps[j, midi-21] = .8
                self.predictions.append([j/100, midi, j/100+.2])
                if j == 100 and midi == 50:
                    continue
                self.notes.append(dict(start=j/100, end=j/100+.2, tick=j*6, ticks=120,
                                       string=string, fret=0, midi=midi, techniques=[],
                                       gain=1., rise=.1, onset=.4))
        self.track = dict(notes=self.notes, setup=dict(tuning=[40,45,50,55,59,64], capo=0))

    def review(self):
        result = review_track(self.track, self.gaps, self.predictions, self.strokes, 3., [])
        self.assertEqual({n['tick'] for n in result}, {n['tick'] for n in self.notes})
        return result

    def test_recover_only_confirmed_chord_string(self):
        self.assertEqual(len(self.review()), 15)
        self.strokes[100] = 0
        self.assertEqual(len(self.review()), 14)
        self.strokes[100, 0] = .8
        self.gaps[100, 29] = 0
        self.assertEqual(len(self.review()), 14)

    def test_preserve_arpeggio(self):
        self.notes[:] = [n for n in self.notes if n['tick'] != 600 or n['string'] == 6]
        self.assertEqual(len(self.review()), len(self.notes))

    def test_held_string_or_written_tie(self):
        old = next(n for n in self.notes if n['tick'] == 360 and n['string'] == 4)
        old['end'] = 1.1
        self.assertEqual(len(self.review()), 14)
        old.update(end=.8, ticks=360)
        self.assertEqual(len(self.review()), 14)

    def test_no_removal_when_models_silent(self):
        self.gaps[:] = 0
        self.predictions = self.predictions[:1]
        self.assertEqual(self.review(), self.notes)

    def test_phase_reset_protects_weak_pitch(self):
        self.gaps[20, 19] = 0
        self.predictions.pop(0)
        self.assertNotIn(self.notes[0], self.review())
        self.notes[0]['phaseReset'] = True
        self.assertIn(self.notes[0], self.review())
