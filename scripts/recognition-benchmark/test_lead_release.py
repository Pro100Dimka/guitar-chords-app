import unittest

import numpy as np
from lead_release import supported_end
from playable_preview import Attack, plan, sustain


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        self.energy = np.zeros((25, 1025))
        self.energy[:, [56, 113, 169]] = [1, 0.7, 0.4]
        self.frames = np.ones((100, 88))

    def stop(self, limit=1):
        return supported_end(self.energy, self.frames, 0, 0.2, limit, 69)

    def test_same_string_continues_up_to_next_attack(self):
        self.assertAlmostEqual(self.stop(0.6), 0.6)
        self.energy *= 0.003
        self.assertAlmostEqual(self.stop(0.6), 0.6)

    def test_gap_and_other_layer(self):
        self.energy[7:12] = 0
        self.assertAlmostEqual(self.stop(), 0.28)
        self.frames[20:] = 0
        self.assertAlmostEqual(self.stop(), 0.2)

    def test_only_an_overtone_remains(self):
        self.energy[5:, :120] = 0
        self.assertAlmostEqual(self.stop(), 0.2)

    def test_open_string_can_ring_during_lower_note(self):
        score = np.ones(88)
        groups = [
            Attack(t, score, score, score, [(t, 0.6, p, 0.5)])
            for t, p in [(0, 64), (0.2, 65)]
        ]
        _, path = plan(
            groups,
            {"tuning": [40, 45, 50, 55, 59, 64], "capo": 0, "cost": 0},
            preserve_ringing=True,
        )
        notes, cuts = sustain(groups, path)
        self.assertEqual(cuts, 0)
        self.assertEqual(len(notes), 2)
        self.assertNotEqual(notes[0][4], notes[1][4])

    def test_upper_tone_should_rise_independently(self):
        from solo_contour import independent_attack

        self.energy[:5] = 0
        self.assertTrue(independent_attack(self.energy, 0.2, 69, [57]))
        self.energy[5:, 28] = 1
        self.assertFalse(independent_attack(self.energy, 0.2, 69, [57]))
        self.assertFalse(independent_attack(self.energy, 0.4, 69, [57]))
