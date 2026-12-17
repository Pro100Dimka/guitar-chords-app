import unittest
from copy import deepcopy

import numpy as np
from phrase_hand import revoice, revoice_picks
from score import validate


class PhraseHandTests(unittest.TestCase):
    def test_picking_pass_preserves_tails_and_locked_strums(self):
        tuning = self.track['setup']['tuning']
        notes = []
        for i, (s, f) in enumerate(
            [(5, 0), (4, 2), (3, 2), (4, 2), (5, 2), (4, 4), (3, 4), (4, 4)]
        ):
            notes.append(
                {
                    'start': i * 0.2,
                    'end': i * 0.2 + 0.32,
                    'tick': i * 120,
                    'ticks': 120,
                    'string': s,
                    'fret': f,
                    'midi': tuning[6 - s] + f,
                    'techniques': ['letRing'],
                }
            )
        chord = [dict(n, tick=1440, start=2.0, end=2.2) for n in self.track['notes'][:3]]
        self.track['notes'] = notes + chord
        before = deepcopy(self.track['notes'])
        self.assertTrue(revoice_picks(self.track))
        self.assertEqual(chord, before[-3:])
        for old, new in zip(before, self.track['notes']):
            for key in ('midi', 'tick', 'ticks', 'start', 'end', 'techniques'):
                self.assertEqual(old[key], new[key])
        validate({'tracks': [self.track], 'clock': None, 'duration': 3.0})

    def test_picking_pass_leaves_strums_alone(self):
        before = deepcopy(self.track)
        self.assertFalse(revoice_picks(self.track))
        self.assertEqual(before, self.track)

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
