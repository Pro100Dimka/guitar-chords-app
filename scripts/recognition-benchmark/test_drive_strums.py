import unittest

import numpy as np
from drive_strums import drive_hits, sounding_strings
from fretboard import RATE, STANDARD


class DriveTests(unittest.TestCase):
    def run_phrase(self, silent=False, pitches=(45, 52, 57)):
        x = np.zeros(RATE * 10)
        times = np.arange(80) / 8
        owners = np.repeat(np.arange(5), 16)
        predictions = []
        strokes = np.zeros((1000, 3))
        for i in range(0, 80, 2):
            t = times[i]
            j = int(t * RATE)
            age = np.arange(3200) / RATE
            if not silent and i != 36:
                x[j : j + 3200] = np.tanh(
                    3
                    * np.exp(-12 * age)
                    * (np.sin(2 * np.pi * 110 * age) + np.sin(2 * np.pi * 165 * age))
                )
            predictions.extend((t, m, t + 0.1) for m in pitches)
            strokes[round(t * 100), 0] = 1
        return drive_hits(x, times, owners, np.ones(5, bool), predictions, strokes)

    def test_gap_in_repeated_chords(self):
        hits, _ = self.run_phrase()
        self.assertEqual(hits, [i for i in range(0, 80, 2) if i != 36])

    def test_no_chords_from_silence_or_octaves(self):
        self.assertFalse(self.run_phrase(silent=True)[0])
        self.assertFalse(self.run_phrase(pitches=(45, 57))[0])

    def test_no_full_grip_from_single_string(self):
        x = np.sin(2 * np.pi * 330 * np.arange(RATE) / RATE)
        shape = sounding_strings(x, 0.2, (0, 2, 2, 1, 0, 0), STANDARD, 0, [(0.2, 64)], False)
        self.assertEqual(shape, (-1, -1, -1, -1, -1, 0))
