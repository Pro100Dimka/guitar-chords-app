import unittest

import numpy as np
from part_rhythm import fill_pluck, fit, review, rhythms, shape


def chord(*frets):
    tuning = [40, 45, 50, 55, 59, 64]
    return [{'midi': tuning[i] + f, 'string': 6 - i, 'fret': f} for i, f in enumerate(frets)]


class PartRhythmTests(unittest.TestCase):
    def test_silent_audio_does_not_copy_other_part(self):
        clock = {'bars': [{'beats': [0, 0.5, 1, 1.5, 2]}], 'pulseTicks': 480}
        tracks = [
            {'notes': [{'tick': t} for t in times]} for times in [[0, 480, 1440], [240, 720, 1200]]
        ]
        maps = rhythms({'clock': clock, 'tracks': tracks}, np.zeros((32000, 2)))
        self.assertEqual(set(maps[0]), {0, 480, 1440})
        self.assertEqual(set(maps[1]), {240, 720, 1200})

    def test_short_stroke_stays_short(self):
        short = chord(3, 5)
        full = chord(3, 5, 5)
        self.assertEqual(fit(short, [short] + [full] * 5, {43, 50, 55}, False), shape(short))

    def test_different_chord_does_not_replace_grip(self):
        a = chord(3, 5, 5)
        self.assertEqual(fit(a, [a] + [chord(5, 7, 7)] * 6, {45, 52, 57}, True), shape(a))

    def test_repeated_pattern_requires_evidence(self):
        groups = {
            t: [{**chord(3)[0], 'tick': t, 'ticks': 120, 'start': t / 960, 'end': t / 960 + 0.1}]
            for t in (0, 960)
        }
        self.assertFalse(fill_pluck(groups, 480, 0.5, 480, set(), np.zeros(88), 480))
        self.assertTrue(fill_pluck(groups, 480, 0.5, 480, {43}, np.zeros(88), 480))
        self.assertEqual(groups[480][0]['midi'], 43)

    def test_no_clock(self):
        self.assertFalse(review({}, None, [], None))
