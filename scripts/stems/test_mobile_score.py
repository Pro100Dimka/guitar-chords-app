import unittest

import numpy as np
from mobile_score import resample, tablature


class AndroidScoreTest(unittest.TestCase):
    def test_bandlimited_stereo(self):
        t = np.arange(44100)/44100
        stereo = np.stack([np.sin(2*np.pi*f*t) for f in (440, 11000)], axis=1).astype('f')
        result = resample(stereo, 44100, 16000)
        self.assertEqual(result.shape, (16000, 2))
        self.assertLess(abs(result[50:-50, 1]).max(), .002)
        expected = np.sin(2*np.pi*440*np.arange(16000)/16000)
        self.assertLess(abs(result[50:-50, 0]-expected[50:-50]).max(), .002)

    def test_compound_pickup_and_duration(self):
        clock = dict(bpm=120, meter=[6, 8], bars=[
            dict(tick=0, beats=[0., .75], pickup=True),
            dict(tick=720, beats=[.75, 1.5, 2.25], pickup=False)])
        track = dict(setup=dict(tuning=[40,45,50,55,59,64], capo=2),
                     bars=[dict(chords=[]), dict(chords=[])],
                     notes=[dict(string=6, fret=0, tick=720, ticks=240,
                                 start=.76, end=1.5, techniques=['letRing'], kind='single')])
        tab = tablature(dict(clock=clock, tracks=[track]))
        self.assertEqual(tab['grid'][0]['beats'], [0., .25, .5, .75])
        self.assertEqual(tab['grid'][1]['tick'], 36)
        self.assertEqual(tab['tuning'][0], 42)
        self.assertEqual(tab['notes'][0]['duration'], 12)
        self.assertAlmostEqual(tab['notes'][0]['soundingSeconds'], .74)
