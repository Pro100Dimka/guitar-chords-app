import tempfile
import unittest
from pathlib import Path

import numpy as np
from mobile_score import independent, read_capture, tablature


class AndroidScoreTest(unittest.TestCase):
    def test_native_stream(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/'frames'
            for beats in (0, 3):
                path.write_bytes(np.array([1, -2, 3, -4], '<i2').tobytes() +
                                 np.arange(354, dtype='<f4').tobytes() +
                                 np.arange(beats*2, dtype='<f4').tobytes() +
                                 np.array([2, beats], '<u4').tobytes())
                pcm, heads, logits = read_capture(path)
                self.assertEqual(pcm.tolist(), [[1, -2], [3, -4]])
                self.assertEqual(heads[1, 176], 353)
                self.assertEqual(logits.shape, (beats, 2))
                del pcm, heads, logits

    def test_side_is_not_an_automatic_second_part(self):
        main = [dict(start=i/2, midi=48) for i in range(12)]
        bleed = [dict(start=i/2+.04, midi=48) for i in range(12)]
        lead = [dict(start=i/2, midi=60+i%4) for i in range(12)]
        self.assertFalse(independent(main, bleed))
        self.assertEqual(independent(main, bleed+lead), lead)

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
