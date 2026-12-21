import unittest
from unittest.mock import patch

import numpy as np
from direct_guitar import STANDARD
from voice_timbre import by_timbre, fingerprint


class TestVoiceTimbre(unittest.TestCase):
    def setUp(self):
        self.route = [
            ([45, 52], [64]),
            ([45, 52], [67]),
            ([47, 54, 69], []),
            ([47, 54], [71]),
            ([47, 54], [72]),
        ]
        self.rows = [
            (i * 0.25, sorted(a + b), {}) for i, (a, b) in enumerate(self.route)
        ]
        self.scores = {
            (i, p): 1 if p >= 64 else -1
            for i, (_, keys, _) in enumerate(self.rows)
            for p in keys
        }

    def adjust(self, extra=()):
        with patch("voice_timbre.fingerprint", return_value=self.scores):
            return by_timbre(
                self.rows, self.route, 0.5, None, None, STANDARD, extra=extra
            )

    def test_transfer_only_heard_notes_and_preserve_center(self):
        moved = self.adjust()
        self.assertEqual(moved[2], ([47, 54], [69]))
        self.assertEqual(
            [sorted(a + b) for a, b in moved], [keys for _, keys, _ in self.rows]
        )
        self.assertEqual(self.adjust(extra=[(0.6, 0.8, 73, 0.6)]), self.route)

    def test_repeated_chord_and_connected_soft_note_stay_in_place(self):
        self.route[4] = self.route[2]
        self.rows[4] = (1.0, self.rows[2][1], {})
        self.scores[4, 69] = 1
        self.scores[1, 67] = -1
        self.assertEqual(self.adjust(), self.route)

    def test_quiet_melodic_pair_between_strums_keeps_its_staff(self):
        self.route.extend([([], [67]), ([], [69])])
        self.rows.extend([(3.0, [67], {}), (3.8, [69], {})])
        self.scores.update({(5, 67): -1, (6, 69): -1})
        self.assertEqual(self.adjust()[-2:], self.route[-2:])

    def test_no_profile_from_a_single_guitar(self):
        single = [(keys, []) for t, keys, info in self.rows]
        self.assertIs(by_timbre(self.rows, single, 0.5, None, None, STANDARD), single)

    def test_profiles_are_finite_at_edges_and_stable_under_gain(self):
        rows = []
        route = []
        wave = np.zeros(16000, dtype="f")
        frames = np.zeros((100, 88), dtype="f")
        for i in range(11):
            k = i * 10 if i < 10 else 99
            p = 64 + i % 4
            rows.append((k / 100, [45, 52, p], {q: (0.8, 0) for q in [45, 52, p]}))
            route.append(([45, 52], [p]))
            end = min(k + 10, 100)
            seconds = np.arange(160 * (end - k)) / 16000
            wave[k * 160 : end * 160] = sum(
                np.sin(seconds * 2 * np.pi * 440 * 2 ** ((q - 69) / 12))
                for q in [45, 52, p]
            )
            frames[k:end, p - 21] = 0.8
        scores = fingerprint(rows, route, wave, frames)
        quiet = fingerprint(rows, route, wave / 20, frames)
        self.assertEqual(len(scores), 33)
        self.assertTrue(all(np.isfinite(v) for v in scores.values()))
        self.assertEqual(
            [v > 0 for v in scores.values()], [v > 0 for v in quiet.values()]
        )
