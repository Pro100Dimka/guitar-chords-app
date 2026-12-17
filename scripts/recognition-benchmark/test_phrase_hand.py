import unittest
from copy import deepcopy

import numpy as np
from phrase_hand import revoice
from score import validate


class PhraseHandTests(unittest.TestCase):
    def setUp(self):
        tuning = [40, 45, 50, 55, 59, 64]
        self.strokes = np.zeros((400, 3))
        notes = []
        for i, fret in enumerate([0, 0, 2, 2, 0, 0]):
            start = 0.4 * (i + 1)
            self.strokes[round(start * 100), i % 2] = 0.9
            for string, offset in [(5, 0), (4, 2), (3, 2)]:
                notes.append(
                    {
                        'start': start,
                        'end': start + 0.3,
                        'tick': i * 480,
                        'ticks': 480,
                        'midi': tuning[6 - string] + fret + offset,
                        'techniques': ['letRing'],
                        'string': string,
                        'fret': fret + offset,
                    }
                )
        self.track = {'notes': notes, 'setup': {'tuning': tuning, 'capo': 0}}

    def test_movable_shape_preserves_sound_and_written_time(self):
        def events():
            return [
                (n['midi'], n['start'], n['end'], n['tick'], n['ticks'])
                for n in self.track['notes']
            ]

        before = events()
        self.assertTrue(revoice(self.track, self.strokes))
        self.assertEqual(before, events())
        validate({'tracks': [self.track], 'duration': 4.0, 'clock': None})

    def test_no_evidence_or_muted(self):
        before = deepcopy(self.track)
        self.assertFalse(revoice(self.track, self.strokes * 0))
        self.strokes[:, 2] = 1.0
        self.assertFalse(revoice(self.track, self.strokes))
        self.assertEqual(before, self.track)

    def test_lock_single_pick_and_technique(self):
        del self.track['notes'][1:3]
        self.track['notes'][4]['techniques'] = ['hammerOn?']
        before = deepcopy(self.track['notes'][:10])
        revoice(self.track, self.strokes)
        self.assertEqual(before, self.track['notes'][:10])
