import unittest

import numpy as np

from weak_attacks import recover, screen


class WeakAttacks(unittest.TestCase):
    def setUp(self):
        self.audio = np.zeros(16000 * 10, 'f')
        self.frames = np.zeros((1000, 177))
        self.frames[:, 0] = np.arange(1000) / 100
        self.strums = np.zeros((1000, 3))
        self.gaps = np.zeros((1000, 88))
        self.events = []
        self.gt = []

    def event(self, t, m):
        self.events.append(dict(start=t, midi=m, onset=0.3, rise=0.1, gain=1.0))
        self.gaps[round(t * 100), m - 21] = 0.85
        self.gt.append((t, m, t + 0.1))

    def weak(self, t, m):
        j = round(100 * t)
        self.frames[j : j + 7, m - 20] = 0.45
        self.frames[j, m + 68] = 0.35
        self.gt.append((t, m, t + 0.1))
        self.audio[j * 160 : j * 160 + 100] = np.random.default_rng(1).normal(size=100) * 0.01

    def found(self):
        notes = recover(
            self.audio, self.audio, self.frames, self.events, self.gt, self.strums, self.gaps
        )
        return [(n['start'], n['midi']) for n in notes if n.get('recovered')]

    def test_quiet_pick_needs_transient_and_pitch_ridge(self):
        for i in (1, 2, 3, 5, 6, 7):
            self.event(i * 0.25, 60)
        self.strums[100, 0] = 0.7
        self.gaps[100, 39] = 0.8
        self.assertFalse(self.found())
        self.weak(1.0, 60)
        self.assertEqual(self.found(), [(1.0, 60)])
        self.audio.fill(0)
        self.assertFalse(self.found())

    def test_repeated_strums_and_silent_gaps(self):
        t = 0.3
        missed = []
        for i in range(3):
            for dt in (0.2, 0.35, 0.2, 0.35, 0.55):
                for m in (47, 54):
                    self.event(t, m)
                t += dt
            missed.append(t - 0.2)
            for m in (47, 54):
                self.weak(missed[-1], m)
        for m in (47, 54):
            self.event(t, m)
        self.assertEqual(len(self.found()), 6)
        self.audio.fill(0)
        self.assertFalse(self.found())

    def test_local_model_failure_and_real_phase_reset(self):
        for i in range(10):
            self.event(0.2 * i, 62)
        self.gt.pop()
        self.gaps[180] = 0

        def count():
            return len(screen(self.events, self.gt, self.gaps, self.strums))

        self.assertEqual(count(), 9)
        self.events[-1]['phaseReset'] = True
        self.assertEqual(count(), 10)
        self.events[-1]['phaseReset'] = False
        self.gaps.fill(0)
        self.assertEqual(count(), 10)
