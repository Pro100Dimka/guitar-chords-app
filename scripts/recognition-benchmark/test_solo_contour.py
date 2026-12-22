import unittest
from unittest.mock import patch

import numpy as np
from solo_contour import complete, segments


class SoloTest(unittest.TestCase):
    def test_hold_then_change(self):
        a = np.ones(30)
        q = a.copy()
        q[5:8] = 0
        p = np.repeat([60.0, 64.0], 15)
        for volume in (1, 0.005):
            notes = list(segments(p, q, a * volume, a, a * 0))
            self.assertEqual([r[:3] for r in notes], [(0, 15, 60), (15, 30, 64)])

    def test_silence_and_new_attack(self):
        a = np.ones(40)
        v = a.copy()
        v[11:20] = 0
        notes = list(segments(a * 69, a, v, a, np.diff(v, prepend=0)))
        self.assertEqual([r[:3] for r in notes], [(0, 11, 69), (20, 40, 69)])
        self.assertFalse(list(segments(a * 69, a, v, a * 0.04, a * 0)))

    def test_preserve_roles(self):
        axis = np.arange(10, dtype=float)
        layer = {"time": axis, "waveform": np.cos(np.arange(160000) * 0.13)}
        for mode, key, expected in [("pick", 65, 3), ("strum", 65, 0), ("rest", 60, 0)]:
            rows = []
            events = [(t, t + 0.2, key, 0.8, 0.8, 4) for t in (1, 1.4, 1.7)]
            with patch("solo_contour.decode", return_value=events):
                complete(
                    (None, None, np.zeros((250, 1025)), None),
                    [layer],
                    axis,
                    4,
                    [(0, 3, 60)],
                    rows,
                    [],
                    [mode] * 3,
                )
            self.assertEqual(len(rows), expected)

    def test_short_filtered_attack_requires_pitch(self):
        from solo_contour import accents

        levels = np.ones(150)
        levels[50:54] = 8
        x = np.repeat(levels, 320) * np.tile(np.sin(np.arange(320)), 150)
        pitch = np.full(150, 72.0)
        q = np.zeros(150)
        strength = np.zeros(75)
        args = x, np.ones(150), pitch, q, pitch[::2] - 12, strength
        self.assertFalse(list(accents(*args)))
        strength[26] = 5
        self.assertEqual([r[:3] for r in accents(*args)], [(50, 54, 60)])

    def test_move_single_attack_only(self):
        from playable_preview import Attack
        from solo_contour import reassign

        signal = np.zeros((250, 1025))
        signal[[25, 35, 45, 55], 60] = 1
        layer = {"time": np.arange(10)}
        main = [
            [0, 0.5, 50, 0.7],
            [1.4, 1.6, 60, 0.7],
            [1.8, 2, 61, 0.8],
            [1.8, 2, 64, 0.7],
        ]
        rows = [
            (Attack(t, None, None, None, [(t, t + 0.1, 62, 0.7)]), 0, 0)
            for t in [1, 2.2]
        ]
        reassign(
            (None, signal, signal, None),
            [layer],
            np.arange(10),
            4,
            main,
            rows,
            [],
            ["pick"] * 3,
        )
        self.assertEqual([g.time for g, _, _ in rows], [1, 1.4, 2.2])
        self.assertEqual([n[0] for n in main], [0, 1.8, 1.8])

    def test_crossing_requires_a_phrase_and_a_separate_attack(self):
        from solo_contour import crossing

        note = (1.0, 1.12, 53, 0.8, 0.7, 6.0)
        phrase = [(0.75, 0.9, 58, 0.7, 0.7, 5.0), (1.2, 1.4, 60, 0.7, 0.7, 5.0)]
        extra = np.zeros((75, 1025))
        self.assertFalse(crossing(note, phrase, [], extra, 0.5))
        extra[25:27, [22, 45, 67]] = 1
        self.assertTrue(crossing(note, phrase, [], extra, 0.5))
        self.assertFalse(crossing(note, phrase[:1], [], extra, 0.5))
        self.assertFalse(crossing(note, phrase, [(1.0, 1.3, 60)], extra, 0.5))

    def test_upper_voice_requires_pitch_agreement(self):
        from playable_preview import Attack
        from solo_contour import bridge_chords

        for pitch, expected in [(72, 3), (60, 2)]:
            axis = np.arange(10) * 0.5
            frame = np.ones((500, 88))
            layer = {"time": axis, "frame": frame, "continuous": frame}
            rows = [
                (Attack(t, None, None, None, [(t, t + 0.2, 67, 0.7)]), 0, 0)
                for t in (0.75, 1.25)
            ]
            main = [(1, 1.2, p) for p in (45, 52, 60)]
            with (
                patch("solo_contour.independent_attack", return_value=True),
                patch("solo_contour.foreground", return_value=np.ones(1000)),
                patch("lead_transients.harmonic_path", return_value=(pitch, 7, 6)),
            ):
                bridge_chords(
                    [(1.0, 1.18, 72, 0.8, 0.65, 4)],
                    (None,) * 4,
                    [layer],
                    axis,
                    4,
                    main,
                    rows,
                    [],
                    ["pick"] * 3,
                )
            self.assertEqual(len(rows), expected)

            if expected == 3:
                self.assertAlmostEqual(rows[1][0].notes[0][1], 1.25)
