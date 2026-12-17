import unittest

import numpy as np
from fretboard import RATE, STANDARD
from guitar_conflicts import alternative, fingering, independent, linked, pan, review


class Conflicts(unittest.TestCase):
    def test_drop_d_before_second_voice(self):
        notes = [{'string': 3, 'midi': 55}]
        tuning, capo = alternative(notes, 38, {'tuning': STANDARD, 'capo': 0}, [])
        self.assertEqual((tuning[0], capo), (38, 0))

    def test_uncorroborated_partial_keeps_score_intact(self):
        t = np.arange(RATE) / RATE
        x = (np.sin(2 * np.pi * 220 * t) + 0.45 * np.sin(2 * np.pi * 440 * t)) * (t >= 0.25)
        notes = [
            {'start': 0.25, 'midi': m, 'string': s, 'fret': f, 'tick': 120}
            for m, s, f in [(57, 3, 2), (69, 1, 5)]
        ]
        original = [n.copy() for n in notes]
        rows = review({'notes': notes}, x, None, [], [], np.zeros((100, 88)))
        self.assertEqual([(r['kind'], r['midi']) for r in rows], [('partial', 69)])
        self.assertEqual(notes, original)

    def test_unique_melodies_and_effects(self):
        a = [(0.2 * i, m, -0.6) for i, m in enumerate([40, 44, 45, 43, 50, 49, 45, 48, 47])]
        b = [(0.1 + 0.22 * i, m, 0.6) for i, m in enumerate([60, 64, 67, 68, 65, 67, 64, 65])]
        self.assertTrue(independent(a + b))
        for delta in (0, 0.1, 0.3):
            for shift in (0, 12):
                self.assertFalse(independent(a + [(t + delta, m + shift, 0.6) for t, m, _ in a]))
        self.assertFalse(independent(a + [(t + 2, m, p) for t, m, p in b]))
        self.assertFalse(independent([(t, m, 0.0) for t, m, _ in a + b]))

    def test_pan_and_partial(self):
        t = np.arange(RATE) / RATE - 0.25

        def wave(h):
            return np.sin(2 * np.pi * 220 * h * t) * (t >= 0)

        x = wave(1) + 0.45 * wave(2)
        self.assertTrue(linked(x, 0.25, 57, 69))
        self.assertFalse(linked(wave(1) + 0.45 * wave(2.04), 0.25, 57, 69))
        self.assertLess(pan(np.column_stack((x, 0.2 * x)), 0.25, 57), -0.5)
        self.assertAlmostEqual(pan(np.column_stack((x, x)), 0.25, 57), 0.0)
        self.assertIsNone(pan(None, 0.25, 57))

    def test_crossing_and_alternative_grip(self):
        setup = {'tuning': STANDARD, 'capo': 0}
        notes = [{'string': 6, 'midi': 45}, {'string': 4, 'midi': 50}]
        kind, slots = fingering(notes, 40, setup)
        self.assertEqual(kind, 'revoice')
        self.assertEqual(slots, [(5, 0), (4, 0), (6, 0)])
        self.assertEqual(fingering(notes, 41, setup)[0], 'revoice')
        self.assertEqual(fingering(notes, 39, setup)[0], 'blocked')
        self.assertEqual(fingering(notes, 64, setup)[0], 'free')
