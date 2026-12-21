import unittest
from unittest.mock import patch

import numpy as np
from expression_preview import RATE, articulate, playback_positions, string_decay
from guitar_expression import analyse


class TestExpressionPreview(unittest.TestCase):
    def test_lead_sustain_follows_source_without_boosting_pick_or_silence(self):
        from expression_preview import lead_sustain

        t = np.arange(RATE) / RATE
        source = np.sin(2 * np.pi * 440 * t)
        sound = source * np.exp(-3 * t)
        result = lead_sustain(sound, source)
        np.testing.assert_array_equal(result[:1600], sound[:1600])
        self.assertGreater(np.std(result[-1600:]), 3 * np.std(sound[-1600:]))
        np.testing.assert_allclose(lead_sustain(sound, sound), sound)
        np.testing.assert_array_equal(lead_sustain(sound, source * 0), sound)

    def test_confirmed_lead_uses_its_own_pitch_motion_only(self):
        time = np.arange(RATE * 2) / RATE
        frequency = 440 * 2 ** (0.4 * np.sin(2 * np.pi * 5 * time) / 12)
        layer = {
            "time": np.array([0, 1]),
            "score": np.ones((2, 88)),
            "accent": np.ones(2),
            "waveform": np.sin(2 * np.pi * 440 * time),
            "lead_waveform": np.sin(2 * np.pi * np.cumsum(frequency) / RATE),
            "lead_attacks": {(0, 69)},
        }
        details = {}
        notes = [(t, t + 0.85, 69, 0.7, 5, 5) for t in (0, 1)]
        analyse({"sources": {0: 0, 1: 0}}, notes, [layer], performance=details)
        self.assertGreater(np.ptp(details[0, 69]["curve"]), 0.5)
        self.assertNotIn("curve", details[1, 69])

    def test_damping_has_shorter_tail_and_keeps_pick(self):
        j = np.arange(RATE // 4)
        wave = np.sin(2 * np.pi * 110 * j / RATE) + 0.4 * np.sin(
            2 * np.pi * 1760 * j / RATE
        )
        dry = articulate(wave, [], 45)
        muted = articulate(wave, ["PM"], 45)
        dead = articulate(wave, ["Dead"], 45)
        np.testing.assert_array_equal(wave, dry)
        self.assertGreater(np.std(muted[:80]), 0.5 * np.std(dry[:80]))
        self.assertLess(np.std(muted[-500:]), 0.15 * np.std(dry[-500:]))
        self.assertLess(np.std(dead[-500:]), 0.01 * np.std(muted[-500:]))
        self.assertGreater(np.std(articulate(wave, ["Accent"], 45)), np.std(dry))
        self.assertFalse(articulate(wave, ["Staccato"], 45)[-500:].any())

    def test_contour_preserves_timing_and_direction(self):
        j = np.arange(5000)
        plain = playback_positions(j, 1.5, None)
        np.testing.assert_array_equal(plain, j * 1.5)
        shifted = playback_positions(j, 1.5, np.linspace(0, 2, 15))
        self.assertEqual(shifted[0], 0)
        self.assertTrue(np.all(np.diff(shifted) > 0))
        self.assertGreater(shifted[-1], plain[-1])

    def test_independent_strings(self):
        t = np.arange(3200) / RATE
        signal = np.sin(2 * np.pi * 110 * t) * np.exp(-24 * t) + np.sin(
            2 * np.pi * 659.25 * t
        )
        for gain in [1.0, 0.01]:
            self.assertLess(string_decay(gain * signal, [45]), 0.05)
            self.assertGreater(string_decay(gain * signal, [76]), 0.95)

    def test_isolated_mute_remains_a_hypothesis(self):
        times = np.arange(4) * 0.2
        t = np.arange(3200) / RATE
        layer = {
            "time": times,
            "score": np.ones((4, 88)),
            "accent": np.ones(4),
            "waveform": np.tile(np.sin(2 * np.pi * 110 * t) * np.exp(-24 * t), 4),
        }
        setup = {"sources": dict.fromkeys(times, 0)}
        notes = [(k, k + 0.15, 45, 0.6, 1, 0) for k in times]
        for flags, expected in [([0, 1, 0, 0], False), ([1] * 4, True)]:
            details = {}
            with patch("guitar_expression.palm_mutes", return_value=flags):
                events = analyse(setup, notes, [layer], performance=details)
            self.assertEqual("PM" in events[1][2], expected)
            self.assertEqual("PM" in events[1][3], not expected)
            self.assertEqual(details[times[1], 45]["marks"], events[1][2])
