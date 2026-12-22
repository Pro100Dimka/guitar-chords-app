import unittest

import numpy as np
from fretboard import RATE
from outer_voices import repeated_picks, ringing, spectra


class OuterVoices(unittest.TestCase):
    def test_separate_strum_ranges(self):
        from outer_voices import connected

        self.assertFalse(connected([{41, 48}, {55, 60}, {41, 48}]))
        self.assertTrue(connected([{41, 48}, {55, 60}, {48, 55}]))
        self.assertFalse(connected([set()]))

    def test_spectrum_transposition(self):
        for midi in [47, 58, 69]:
            t = np.arange(RATE) / RATE
            x = np.sin(2 * np.pi * 440 * 2 ** ((midi - 69) / 12) * t) * (t > 0.5)
            s = spectra(x, [0.5])
            self.assertEqual(35 + s[0, 1].argmax(), midi)

    def test_moving_shapes(self):
        for shift in [-2, 0, 3]:
            tune = [x + shift for x in [40, 45, 50, 55, 59, 64]]
            groups = []
            for j in range(18):
                fret = (0, 2, 4)[j // 6]
                groups.append(
                    [
                        {
                            'midi': tune[1] + fret + m,
                            'string': 5 - k,
                            'fret': fret + (2 if k else 0),
                            'start': 0.2 * j,
                            'techniques': [],
                        }
                        for k, m in enumerate([0, 7, 12])
                    ]
                )
            sal = np.zeros((18, 2, 50))
            audio = np.random.default_rng(1).normal(size=RATE * 4)
            self.assertFalse(ringing(groups, sal, tune, audio))
            sal[:, :, tune[-2] - 35] = 0.6
            result = ringing(groups, sal, tune, audio)
            self.assertTrue(result)
            for shape in result.values():
                self.assertEqual(shape[-1], (2, 0, tune[-2]))
            for g in groups:
                g[0]['techniques'] = ['palmMute']
            self.assertFalse(ringing(groups, sal, tune, audio))

    def test_keep_independently_attacked_note(self):
        def note(t, m):
            return {'tick': t * 120, 'string': 3, 'fret': m - 55, 'midi': m, 'techniques': []}

        groups = [[note(j, 55 + j % 3)] for j in range(15)]
        groups[6].append(dict(note(6, 64), string=1, fret=0))
        z = np.zeros((15, 2, 50))
        self.assertIn(6, repeated_picks(groups, [{'tick': 0}], z))
        z[6, 1, 64 - 35] = 1
        self.assertNotIn(6, repeated_picks(groups, [{'tick': 0}], z))
