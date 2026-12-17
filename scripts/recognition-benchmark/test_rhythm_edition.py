import unittest

import numpy as np
from fretboard import STANDARD, hand
from rhythm_edition import hits, recurring, shapes


class RhythmEditionTests(unittest.TestCase):
    def test_every_shape_is_a_playable_triad(self):
        self.assertEqual(len(shapes()), 24)
        for (root, minor), shape in shapes().items():
            played = [(m + f - root) % 12 for m, f in zip(STANDARD, shape) if f >= 0]
            self.assertIn(len(played), (5, 6))
            self.assertEqual(set(played), {0, 3 if minor else 4, 7})
            self.assertTrue(hand(shape))

    def test_silent_grid(self):
        self.assertEqual(hits(np.zeros(32000), [0.25, 0.5, 0.75], []), [])

    def test_repetitions_leave_a_gap(self):
        owners = np.repeat(np.arange(4), 8)
        harmony = [(0, False, False)] * 16
        attacks = [0, 2, 6, 8, 10, 14, 16, 18, 22, 24, 30]
        self.assertEqual(recurring(attacks, owners, harmony, [True] * 4), attacks)

    def test_same_root_can_change_mode(self):
        from rhythm_edition import decode_harmony

        time = np.arange(16000) / 16000

        def tone(m):
            return np.sin(2 * np.pi * 440 * 2 ** ((m - 69) / 12) * time)

        for root in range(12):
            audio = np.concatenate(
                [sum(tone(48 + root + d) for d in (0, q, 7, 12, 12 + q)) for q in (3, 4, 3, 4)]
            )
            bass = np.tile(tone(36 + root), 4)
            got = decode_harmony(np.arange(16) * 0.25, audio, bass, audio)
            self.assertEqual(
                [(r, m) for r, m, _ in got], [(root, i // 4 % 2 == 0) for i in range(16)]
            )

    def test_other_guitar_cannot_fill_a_silent_measure(self):
        from rhythm_edition import phrase_hits, spectral_flux

        silent = np.zeros(16000 * 8)
        loud = np.random.default_rng(19).normal(size=len(silent))
        found = phrase_hits(
            [],
            np.arange(64) / 8,
            np.repeat(np.arange(4), 16),
            [True] * 4,
            spectral_flux(silent),
            [silent, loud],
            loud,
        )
        self.assertEqual(found, [])

    def test_chord_anticipation_does_not_cross_barline(self):
        from rhythm_edition import anticipate

        old = (0, False, False)
        new = (2, False, False)
        labels = anticipate(
            [old, new], [1, 2], [0, 0.125, 0.25, 0.375], np.ones(16000), [0, 0, 1, 1]
        )
        self.assertEqual(labels[1], old)
