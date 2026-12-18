import unittest

import numpy as np
from drive_contacts import contacts
from stroke_decisions import Pulse


class DriveContactsTest(unittest.TestCase):
    tune = (40, 45, 50, 55, 59, 64)

    def phrase(self, widths, observations, energies=None):
        grip = [0, 2, 2, 0, 0, 0]
        for t, width in enumerate(widths):
            g = [
                {
                    'midi': self.tune[j] + grip[j],
                    'string': 6 - j,
                    'fret': grip[j],
                    'arranged': True,
                    'rhythmGrip': grip,
                }
                for j in range(width)
            ]
            levels = np.zeros(88)
            if energies is not None:
                levels[[19, 26, 31]] = energies[t]
            yield g, Pulse(t, t / 2, levels, 0.6), observations

    def test_upper_note_can_move_independently(self):
        for shift in [-1, 1]:
            run = list(self.phrase([2] * 6, {47 + shift, 52}))
            self.assertEqual([g[1]['midi'] for _, g in contacts(run, self.tune)], [47 + shift] * 6)

    def test_no_ambiguous_or_short_correction(self):
        for notes in [{48}, {48, 47, 52}, {46, 48, 52}]:
            self.assertFalse(list(contacts(list(self.phrase([2] * 6, notes)), self.tune)))
        self.assertFalse(list(contacts(list(self.phrase([2] * 3, {48, 52})), self.tune)))

    def test_full_shape_and_top_attack_required(self):
        for widths, obs, count in [
            ([3] * 5, {59}, 0),
            ([5, 3, 3, 3], {52}, 0),
            ([5, 3, 3, 3], {59}, 3),
        ]:
            edits = list(contacts(list(self.phrase(widths, obs)), self.tune))
            self.assertEqual(len(edits), count)
            for _, group in edits:
                self.assertEqual([n['midi'] for n in group], [40, 47, 52, 55, 59])

    def test_picking_and_ringing(self):
        energy = [[0.8, 0.05, 0.05], [0.05, 0.8, 0.05], [0.05, 0.05, 0.8], [0.7, 0.05, 0.8]]
        edits = list(contacts(list(self.phrase([3] * 4, set(), energy)), self.tune))
        self.assertEqual([[n['midi'] for n in g] for _, g in edits], [[40], [47], [52]])
