import unittest

import numpy as np
from combination_tones import RATE, hz, proposals
from stroke_decisions import Pulse


class CombinationTests(unittest.TestCase):
    def trial(self, root, third=False, muted=False, distorted=True):
        def grip(notes):
            return [
                {
                    'midi': m,
                    'arranged': True,
                    'techniques': ['palmMute'] if muted else [],
                    'fret': 1,
                }
                for m in notes
            ]

        g = grip([root, root + 7, root + 12, root + 16])
        groups = {0: grip([root - 2, root + 5]), 4: g, 8: g}
        t = np.arange(4096) / RATE
        tones = [hz(root), hz(root + 7), 2 * hz(root)]
        if distorted:
            tones.append(hz(root) + hz(root + 7))
        if third:
            tones.extend(hz(root + 16) * np.arange(1, 7))
        y = sum(np.sin(2 * np.pi * f * t) for f in tones)
        y[:2048] = 0
        return list(proposals(groups, {4: Pulse(4, 2048 / RATE, np.zeros(88), 1)}, y, 4))

    def test_distortion_peak_is_not_an_independent_third(self):
        for root in [41, 46, 51]:
            proposals = self.trial(root)
            self.assertEqual([n['midi'] for n in proposals[0][1]], [root, root + 7, root + 12])
            self.assertFalse(self.trial(root, third=True))
            self.assertFalse(self.trial(root, muted=True))
            self.assertFalse(self.trial(root, distorted=False))
