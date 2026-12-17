import unittest

import numpy as np
from drive_strums import repeated_fifths
from fretboard import RATE
from stereo_roles import (
    best_line,
    detect_windows,
    phrase_scores,
    regions,
    separate_roles,
)


class StereoRolesTests(unittest.TestCase):
    def test_melody_without_rhythm_attacks_at_two_tempos(self):
        for interval in (0.16, 0.31):
            pitches = [57, 62, 60, 67, 60, 60, 55]
            starts = np.arange(len(pitches)) * interval
            audio = np.zeros((round((starts[-1] + interval) * RATE), 2))
            gaps = np.zeros((round(len(audio) / RATE * 100), 88))
            for t, m in zip(starts, pitches):
                age = np.arange(round(0.14 * RATE)) / RATE
                tone = np.sin(2 * np.pi * 440 * 2 ** ((m - 69) / 12) * age)
                wide = 2 * np.sin(2 * np.pi * 110 * age)
                i = round(t * RATE)
                audio[i : i + len(tone)] = np.column_stack((tone + wide, tone - wide))
                gaps[round(t * 100), m - 21] = 1
            scores, _, attacks = phrase_scores(audio, starts, gaps, [])
            self.assertEqual(best_line(scores, attacks), pitches)

    def test_no_continuation_into_silence(self):
        t = np.arange(10 * RATE) / RATE
        mid = np.sin(2 * np.pi * 330 * t) * (t < 6)
        side = np.sin(2 * np.pi * 110 * t) * (((t < 1) | (t >= 2)) & ((t < 4) | (t >= 5)) & (t < 6))
        self.assertEqual(
            detect_windows(np.column_stack((mid + side, mid - side)), np.arange(0, 10, 0.2)),
            [(5, 10), (20, 25)],
        )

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
