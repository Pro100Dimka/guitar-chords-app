import unittest

import numpy as np

from chord_study import TRIADS, TUNING, arrange, grip, harmony


class StudyTests(unittest.TestCase):
    def test_fretboard(self):
        for name, tones in TRIADS.items():
            shape = grip(name)
            self.assertEqual({m%12 for _, _, m in shape}, set(tones))
            for string, fret, midi in shape:
                self.assertEqual(midi, TUNING[6-string]+fret)

    def test_open_strings(self):
        for name, strings in [('Em', [6, 3, 2, 3]), ('D', [4, 1, 3, 1])]:
            notes = arrange([name]*4, [0,1,2,1])
            self.assertEqual([n[0][0] for n in notes], strings)

    def test_inversion_rest_and_major_minor(self):
        t = np.arange(8000)/16000
        def chord(pitches):
            return sum(np.sin(2*np.pi*440*2**((m-69)/12)*t) for m in pitches)
        y = np.concatenate([chord([53,56,61]), chord([53,56,61]), t*0,
                            chord([52,56,61]), chord([52,56,61])])
        names, _ = harmony(y[:, None], 16000, np.arange(6)*.5)
        self.assertEqual(names, ['C#', 'C#', None, 'C#m', 'C#m'])
