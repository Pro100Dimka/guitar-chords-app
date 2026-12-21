import unittest

import numpy as np
from chord_reattack import complete_brushes, restore_strings, rising_partials
from direct_guitar import STANDARD


class TestChordReattack(unittest.TestCase):
    def test_brush_needs_fresh_strings_and_does_not_double_a_solo(self):
        chord = (45, 52, 57, 60, 64)
        hand = [
            (t, p, 0.7)
            for t in (0.2, 0.4, 0.6, 0.8)
            for p in ((57,) if t == 0.6 else chord)
        ]
        offsets = np.zeros_like(self.on)
        obs = dict(self.obs, frame=np.ones_like(self.on), offset=offsets)
        self.on.fill(0)
        self.on[60, 52 - 21] = 0.65
        self.on[61, 60 - 21] = 0.66
        self.assertEqual(complete_brushes([hand, []], obs, STANDARD)[0], hand)
        offsets[59, 52 - 21] = 0.7
        for role in (0, 1):
            hands = [[], []]
            hands[role] = hand
            out = complete_brushes(hands, obs, STANDARD)
            self.assertEqual([p for t, p, _ in out[role] if t == 0.6], [52, 57, 60])
            hands[1 - role] = [(0.61, 72, 0.8)]
            self.assertEqual(complete_brushes(hands, obs, STANDARD), hands)
        self.on[:, 60 - 21] = 0.66
        self.assertEqual(complete_brushes([hand, []], obs, STANDARD)[0], hand)

    def setUp(self):
        self.hands = (
            [
                (0.2, 45, 0.8),
                (0.2, 52, 0.8),
                (0.2, 61, 0.7),
                (0.6, 45, 0.7),
                (0.6, 52, 0.7),
            ],
            [],
        )
        self.wave = np.zeros(16000, dtype="f")
        self.on = np.zeros((100, 88))
        self.on[60, 61 - 21] = 0.41
        self.obs = {"waveform": self.wave, "onset": self.on}

    def strike(self):
        phase = 2 * np.pi * 440 * 2 ** ((61 - 69) / 12) * np.arange(1280) / 16000
        self.wave[9600:10880] = sum(np.sin(h * phase) / h for h in range(1, 11))

    def test_chord_needs_both_local_attack_and_harmonics(self):
        self.assertEqual(
            restore_strings(self.hands, self.obs, 0.5, STANDARD), list(self.hands)
        )
        self.strike()
        hands = restore_strings(self.hands, self.obs, 0.5, STANDARD)
        self.assertEqual([p for t, p, v in hands[0] if t == 0.6], [45, 52, 61])
        self.assertEqual(len(self.hands[0]), 5)
        self.on.fill(0)
        self.assertEqual(
            restore_strings(self.hands, self.obs, 0.5, STANDARD), list(self.hands)
        )

    def test_no_duplicate_of_other_guitar_or_center(self):
        self.strike()
        self.hands[1].append((0.63, 61, 0.6))
        self.assertEqual(
            restore_strings(self.hands, self.obs, 0.5, STANDARD), list(self.hands)
        )
        self.hands[1].clear()
        self.assertEqual(
            restore_strings(
                self.hands, self.obs, 0.5, STANDARD, extra=[(0.6, 0.8, 61, 0.5)]
            ),
            list(self.hands),
        )

    def test_sustained_tone_and_shared_octave(self):
        self.strike()
        self.assertFalse(rising_partials(self.wave, 60, 61, {49}))
        self.wave[8320:9600] = self.wave[9600:10880]
        self.assertFalse(rising_partials(self.wave, 60, 61, {45, 52}))
        self.assertFalse(rising_partials(self.wave, 1, 61, {45, 52}))
