import unittest

import numpy as np
from stroke_decisions import (
    Pulse,
    attacks,
    broad_strumming,
    contacts,
    echoes,
    held_shape,
    pulses,
)


class StrokeTests(unittest.TestCase):
    def pulse(self, tick, pitches, strength=0.9):
        v = np.zeros(88)
        v[np.array(pitches, dtype=int) - 21] = 0.8
        return Pulse(tick, 1 + tick * 0.1, v, strength)

    def test_contact_separate_from_grip(self):
        tuning = [40, 45, 50, 55, 59, 64]
        for capo in (0, 2):
            chord = [m + capo for m in [40, 47, 52, 55, 59, 64]]
            rows = [self.pulse(i, chord) for i in range(8)]
            self.assertTrue(broad_strumming(rows))
            grip = held_shape(rows, [m + capo for m in tuning])
            self.assertEqual([m for _, _, m in grip], chord)
            partial = self.pulse(2, chord[-3:])
            self.assertEqual(contacts(partial, grip, []), grip[-3:])
            self.assertFalse(
                contacts(partial, grip, [{'midi': chord[0], 'techniques': ['palmMute']}])
            )
            self.assertFalse(contacts(partial, grip, [{'midi': chord[0] + 1, 'techniques': []}]))
            self.assertEqual(attacks(rows, np.zeros(600), {}), [])

    def test_picking_does_not_become_strumming(self):
        rows = [self.pulse(i, [m]) for i, m in enumerate([48, 55, 64, 60] * 4)]
        self.assertFalse(broad_strumming(rows))
        self.assertFalse(broad_strumming([self.pulse(i, [45, 52]) for i in range(12)]))

    def test_protect_real_weak_stroke_and_change(self):
        rows = [self.pulse(i, [], 0) for i in range(7)]
        groups = {
            i: [
                {
                    'start': rows[i].time,
                    'arranged': True,
                    'techniques': [],
                    'rhythmGrip': [0, 2, 2, 0, 0, 0],
                }
            ]
            for i in [0, 2, 3, 4, 6]
        }
        flux = np.zeros(600)
        flux[[237, 277]] = 1
        self.assertEqual(list(echoes(rows, groups, 1, flux)), [3])
        rows[3] = self.pulse(3, [64], 0)
        self.assertFalse(list(echoes(rows, groups, 1, flux)))
        rows[3] = self.pulse(3, [], 0)
        groups[4][0]['rhythmGrip'] = [0, 2, 2, 1, 0, 0]
        self.assertFalse(list(echoes(rows, groups, 1, flux)))

    def test_fast_grid_does_not_duplicate_onset(self):
        g = np.zeros((75, 88))
        g[4, 40] = 1
        rows = list(pulses({'tick': 0, 'beats': [0, 0.32, 0.64]}, 120, g, np.ones((75, 3))))
        self.assertEqual(sum(r.polyphony() for r in rows), 1)
