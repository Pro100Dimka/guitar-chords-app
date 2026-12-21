import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
from lead_phrases import collect_strums, follow, ridges


def row(t, p=69):
    return (
        SimpleNamespace(time=t, notes=[(t, t + 0.1, p, 0.5)], score=np.ones(88)),
        0,
        0,
    )


class TestLeadPhrases(unittest.TestCase):
    def test_keep_simultaneous_strums_and_merge_only_alternating(self):
        for t, expected in [(2.25, 2), (2.5, 0)]:
            parts = [[row(2.0), row(2.25), row(3.5)], [], [], [row(t), row(3.0)]]
            modes = ["pick", "strum", "pick"]
            collect_strums(
                parts, [{"bars": [1]}], ["strum"] * 3, modes, np.arange(13) * 0.5, 4
            )
            self.assertEqual(len(parts[3]), expected)
            self.assertEqual(len(parts[0]) + len(parts[3]), 5)
            self.assertEqual(modes[1], "strum" if expected else "rest")

    def test_both_voices_can_share_a_pitch(self):
        axis = np.arange(9) * 0.5
        main = [(t, t + 0.25, p) for t in np.arange(0, 2, 0.25) for p in (45, 52, 64)]
        for level, count in [(0.85, 3), (0.25, 2)]:
            rows = [row(0.5, 62), row(1.5, 67)]
            with patch(
                "lead_phrases.ridges", return_value=[(1.0, 1.4, 64, level, 0.7)]
            ):
                follow(
                    rows,
                    [],
                    main,
                    [{"time": np.array([1.0])}],
                    axis,
                    4,
                    ["pick", "pick"],
                )
            self.assertEqual(len(rows), count)
        self.assertEqual(len(main), 24)

    def test_real_pitch_rise_and_decay(self):
        waveform = np.zeros(32000)
        audio = np.sin(2 * np.pi * 440 * np.arange(6400) / 16000)
        waveform[8000:14400] = audio
        frame = np.zeros((200, 88))
        frame[50:180, 48] = 0.9
        density = np.zeros_like(frame)
        density[50, 48] = 0.8
        layer = {
            "frame": frame,
            "continuous": density,
            "time": np.array([0.5]),
            "waveform": waveform,
        }
        for volume in (1, 0.01):
            layer["waveform"] = volume * waveform
            notes = list(ridges(layer))
            self.assertEqual(len(notes), 1)
            self.assertEqual(notes[0][2], 69)
            self.assertAlmostEqual(notes[0][1], 0.9, delta=0.08)
        frame[:, 48] = 0.9
        self.assertFalse(list(ridges(layer)))

    def test_gap_requires_independent_motion(self):
        for pitch, expected in [(69, {}), (71, {1: 0})]:
            parts = [[row(2.0), row(3.5)], [], [], [row(2.5), row(3.0)]]
            modes = ["rest", "strum", "rest"]
            points = [(2.5, 2.7, 69, 0.9, 0.8), (2.75, 3, pitch, 0.9, 0.8)]
            with patch("lead_phrases.ridges", return_value=points):
                freed = collect_strums(
                    parts,
                    [{"bars": [1]}],
                    ["strum"] * 3,
                    modes,
                    np.arange(13) * 0.5,
                    4,
                    [{}],
                )
            self.assertEqual(freed, expected)
            self.assertEqual(len(parts[3]), 0 if expected else 2)
