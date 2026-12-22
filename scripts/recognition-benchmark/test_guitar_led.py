import unittest

import numpy as np
from fretboard import RATE
from guitar_led import candidates, light_strokes
from rhythm_edition import activity
from stroke_decisions import Pulse


class GuitarLeadTests(unittest.TestCase):
    def test_rhythm_section_dropouts(self):
        bars = [{'beats': [i, i + 1]} for i in range(5)]
        tone = np.sin(2 * np.pi * 220 * np.arange(RATE) / RATE)

        def audio(levels):
            return np.concatenate([tone * l for l in levels])

        active, independent = activity(
            bars, audio([1, 0.05, 1, 0, 0]), audio([1, 1, 0.05, 0, 0]), audio([1, 1, 1, 1, 0])
        )
        self.assertEqual(active.tolist(), [True, False, False, False, False])
        self.assertEqual(independent.tolist(), [False, True, True, True, False])

    def test_recover_a_strum_only_with_independent_pitch_evidence(self):
        for shift in (-2, 0, 3):
            notes = [
                {'midi': m + shift, 'string': s, 'fret': f}
                for m, s, f in [(45, 5, 0), (52, 4, 2), (57, 3, 2), (61, 2, 2)]
            ]
            pitches = np.zeros(88)
            pitches[[n['midi'] - 21 for n in notes]] = 1
            bar = [Pulse(j, j * 0.25, pitches, 0.9) for j in range(4)]
            groups = {j: notes for j in range(3)}
            pr = np.array([[0.75, n['midi']] for n in notes])
            self.assertEqual([r.tick for r, _ in candidates(bar, groups, set(), pr)], [3])
            self.assertFalse(list(candidates(bar, groups, set(), pr[:1])))
            self.assertFalse(list(candidates(bar, groups, {3}, pr)))
            self.assertFalse(list(candidates(bar, groups, set(), pr + np.array([0.2, 0]))))
            groups = {0: notes[:1], 1: notes, 2: notes, 3: notes}
            self.assertFalse(list(candidates(bar, groups, set(), pr - [0.75, 0])))

    def test_no_chord_fabricated_from_picked_string(self):
        pitches = np.zeros(88)
        pitches[26] = 1
        bar = [Pulse(2, 0.5, pitches, 0.6)]
        note = {'midi': 47, 'string': 5, 'fret': 2, 'techniques': []}
        groups = {0: [note], 4: [note]}
        pr = np.array([[0.5, 47]])
        self.assertFalse(list(candidates(bar, groups, set(), pr)))
        self.assertEqual(next(iter(light_strokes(bar, groups, set(), pr, 1)))[1], ((5, 2, 47),))
        self.assertFalse(list(light_strokes(bar, groups, set(), np.array([[0.5, 48]]), 1)))
        groups[6] = [note, dict(note, midi=52, string=4)]
        self.assertFalse(list(light_strokes(bar, groups, set(), pr, 1)))
