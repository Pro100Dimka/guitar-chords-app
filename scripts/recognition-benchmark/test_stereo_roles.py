import unittest

import numpy as np
from drive_strums import repeated_fifths
from fretboard import RATE
from stereo_roles import regions, separate_roles


class StereoRolesTests(unittest.TestCase):
    def test_octaves_and_triads_are_not_dyads(self):
        times = np.arange(8) * 0.125
        for pitches in [(43, 55), (43, 47, 50), (43, 50, 58)]:
            self.assertFalse(repeated_fifths(times, [(t, m) for t in times for m in pitches]))
        result = repeated_fifths(times, [(t, m) for t in times for m in (43, 50)])
        self.assertEqual(result[2], (43, True))

    def test_only_recurrent_stereo_changes(self):
        t = np.arange(6 * RATE) / RATE
        starts = np.arange(0, 6, 0.2)
        mid = np.sin(2 * np.pi * 330 * t)
        side = np.sin(2 * np.pi * 110 * t)

        def spans(s):
            return regions(np.column_stack((mid + s, mid - s)), starts)

        self.assertFalse(spans(0))
        self.assertFalse(spans(side))
        self.assertFalse(spans(side * ((t < 1) | (t >= 2))))
        self.assertEqual(
            spans(side * (((t < 1) | (t >= 2)) & ((t < 4) | (t >= 5)))), [(5, 10), (20, 25)]
        )

    def test_already_separate_guitars_are_untouched(self):
        self.assertFalse(separate_roles({'tracks': [{}, {}]}, np.zeros((100, 2)), [], None))
