import unittest

import numpy as np
from dense_strumming import contrast, holds, missed, valleys
from stroke_decisions import Pulse


class PhraseTest(unittest.TestCase):
    def setUp(self):
        self.groups = {}
        self.bars = []
        for i in range(6):
            rows = [Pulse(i * 8 + j, float(i * 8 + j) / 8, np.zeros(88), 0.1) for j in range(8)]
            change = np.array([1.0, 1.0, 2.0, 0.6, 0.5, 1.5, 1.0, 1.0])
            for row in rows:
                self.groups[row.tick] = [
                    {'midi': m, 'arranged': True, 'techniques': []} for m in (46, 53)
                ]
            self.bars.append((rows, change, np.full(8, 2)))

    def test_holds_need_a_phrase_and_protect_real_notes(self):
        self.assertFalse(list(holds(self.bars[:3], self.groups, set())))
        self.assertEqual(len(list(holds(self.bars, self.groups, set()))), 6)
        self.bars[0][0][3].pitches[46 - 21] = 0.8
        self.groups[11][0]['techniques'] = ['palmMute']
        self.groups[19][1]['midi'] += 1
        self.assertEqual([s[0].tick for s in holds(self.bars, self.groups, {27})], [34, 42])

    def test_no_single_dips_or_crossing_boundaries(self):
        self.assertFalse(list(valleys(np.array([0.2, 0.2, 2, 1, 0.2, 1, 2, 0.1]))))
        self.assertEqual(list(valleys(np.array([1, 2, 0.1, 0.2, 0.1, 2, 1, 1, 1]))), [(2, 5)])

    def test_muted_repeat_needs_pitch_and_local_change(self):
        rows, change, widths = self.bars[1]
        widths[2] = 0
        del self.groups[10]
        for t in (9, 11):
            for n in self.groups[t]:
                n['techniques'] = ['palmMute']
        evidence = np.array([[rows[2].time, 53, 1.35]])
        self.assertFalse(list(missed(self.bars, self.groups, np.array([[0, 53, 0.2]]))))
        self.assertEqual([r.tick for r, _ in missed(self.bars, self.groups, evidence)], [10])
        change[2] = 0.1
        self.assertFalse(list(missed(self.bars, self.groups, evidence)))

    def test_spectral_change_is_gain_invariant(self):
        x = np.random.default_rng(1).standard_normal(16000)
        times = [0.2, 0.5, 0.9]
        np.testing.assert_allclose(contrast(x, times), contrast(3 * x, times))
        self.assertFalse(contrast(x * 0, times).any())
