import unittest

import numpy as np

from string_sweep import grip_path, positions, restore_strings, sweep, triad_subset


class SweepTest(unittest.TestCase):
    tuning = (40, 45, 50, 55, 59, 64)

    def test_spectral_confirmation_of_partial_strum(self):
        rate = 16000
        seconds = np.arange(rate*2)/rate
        tone = np.sin(2*np.pi*440*2**((64-69)/12)*seconds)
        frames = np.zeros((200, 177))
        frames[:, 0] = np.arange(200)/100
        frames[100, 64+68] = .8
        frames[100:110, 64-20] = .7
        gaps = np.zeros((200, 88))
        gaps[100, 64-21] = .4
        strokes = np.zeros((200, 3))
        strokes[100, 0] = .8

        def decode(audio, attacks):
            notes = [dict(start=t, end=t+.1, midi=m, string=s, fret=0,
                          tick=i*480, ticks=120, techniques=[])
                     for i, t in enumerate((.5, 1., 1.5))
                     for s, m in [(3, 55), (2, 59), (1, 64)] if i != 1 or s != 1]
            track = dict(notes=notes, setup=dict(tuning=self.tuning, capo=0))
            restore_strings(track, audio, frames, gaps, attacks, 2.)
            return [n['midi'] for n in track['notes'] if n['tick'] == 480]

        struck = tone*(seconds >= 1.)
        self.assertEqual(decode(struck, strokes), [55, 59, 64])
        self.assertEqual(decode(tone, strokes), [55, 59])
        self.assertEqual(decode(struck, strokes*0), [55, 59])
        self.assertEqual(decode(struck*0, strokes), [55, 59])

    def test_transposed_triads_and_extensions(self):
        for root in range(40, 52):
            self.assertTrue(triad_subset({root, root+7, root+15}))
            self.assertTrue(triad_subset({root, root+4, root+7}))
            self.assertFalse(triad_subset({root, root+4, root+7, root+10}))

    def test_partial_stroke_preserves_grip(self):
        full = {40: 1., 47: 1., 52: 1., 56: 1., 59: 1., 64: 1.}
        partial = {56: 1., 59: 1.}
        path = grip_path([full, full, partial, full], self.tuning, 0)
        self.assertEqual(path, [(0, 2, 2, 1, 0, 0)]*4)

    def test_change_is_allowed(self):
        a = {40: 1., 47: 1., 52: 1., 56: 1., 59: 1., 64: 1.}
        b = {43: 1., 47: 1., 50: 1., 55: 1., 62: 1., 67: 1.}
        path = grip_path([a]*4+[b]*4, self.tuning, 0)
        self.assertNotEqual(path[0], path[-1])

    def test_capo_and_impossible_grip(self):
        self.assertFalse(positions((40, 41), self.tuning, 0))
        self.assertFalse(positions((40, 47), self.tuning, 2))

    def test_partial_contact_and_mute(self):
        self.assertEqual(sweep({0: -.3, 1: -.3, 2: .6, 3: -.25, 4: .6}, -1), (2, 4))
        self.assertEqual(sweep({0: .6, 1: .6, 2: -.4, 3: -.3}, 1), (0, 1))
        self.assertEqual(sweep({}, 0), ())
