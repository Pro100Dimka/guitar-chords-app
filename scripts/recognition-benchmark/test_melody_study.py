import unittest

import numpy as np

from melody_study import extract, phrase_clock, positions, vary


class MelodyStudyTests(unittest.TestCase):
    def test_meter_and_tempo_from_accents(self):
        for meter, frames in [(3, 30), (4, 23), (5, 24)]:
            logits = np.full((frames*meter*8, 2), -8.)
            logits[10::frames, 0] = 8
            logits[10::frames*meter, 1] = 8
            detected, beats = phrase_clock(logits, 3.)
            self.assertEqual(detected, meter)
            self.assertAlmostEqual(np.mean(np.diff(beats)), frames/50, places=2)

    def test_missing_accents_dont_force_four(self):
        with self.assertRaises(ValueError):
            phrase_clock(np.zeros((500, 2)), 0.)

    def test_register_and_rest(self):
        notes = [[0,2,64], [2,1,67], [3,1,66], [4,2,64], [8,2,59], [10,2,62], [12,4,64]]
        for step in [.5, 1.]:
            audio = np.zeros(int(16000*8*step))
            for start, size, midi in notes:
                i = int(start*step*8000)
                t = np.arange(int(size*step*8000))/16000
                f = 440*2**((midi-69)/12)
                audio[i:i+len(t)] = sum(np.sin(2*np.pi*f*t*h)/h for h in range(1,7))*np.exp(-.6*t)
            detected = extract(audio, 16000, np.arange(9)*step)
            self.assertEqual(detected, notes)
            self.assertEqual(positions(detected), [(1,0),(1,3),(1,2),(1,0),(2,0),(2,3),(1,0)])
            self.assertEqual(vary(detected)[-2:], [[12,2,64], [14,2,64]])
