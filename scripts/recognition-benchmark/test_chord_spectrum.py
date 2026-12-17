import unittest

import numpy as np

from chord_spectrum import fit_attack, review_grips


class SpectrumTest(unittest.TestCase):
    def test_sustained_and_new_string(self):
        t = np.arange(-1600, 1600)/16000
        ringing = np.sin(2*np.pi*110*t)
        attack = np.where(t >= 0, np.sin(2*np.pi*330*t), 0.)
        old = fit_attack(ringing, .1, [45, 64])
        new = fit_attack(ringing+attack, .1, [45, 64])
        self.assertLess(old[64][1], .01)
        self.assertGreater(new[64][1], .2)
        self.assertLess(new[45][1], .05)

    def test_no_attack_at_boundary(self):
        self.assertEqual(fit_attack(np.ones(2000), .01, [45]), {})

    def test_leave_fast_strokes_and_picked_runs_alone(self):
        for step, notes in [(.08, [45, 50]), (.2, [45])]:
            events = [dict(start=.2+i*step, midi=m) for i in range(4) for m in notes]
            result = review_grips(np.zeros(16000), np.zeros((90, 177)),
                                  np.ones((100, 3)), np.ones((100, 88)), events)
            self.assertEqual(result, events)
