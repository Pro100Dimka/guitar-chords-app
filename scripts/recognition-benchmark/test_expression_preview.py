import unittest
from unittest.mock import patch

import numpy as np
from expression_preview import (
    RATE,
    align_pick,
    articulate,
    follow_decay,
    playback_positions,
    string_decay,
)
from guitar_expression import analyse


class TestExpressionPreview(unittest.TestCase):
    def test_align_pick_ignores_contact_and_preserves_bank(self):
        for rate in (16000, 32000):
            t = np.arange(rate // 5) / rate
            wave = np.sin(2 * np.pi * 220 * t)
            wave[: rate // 40] = 0
            wave[5] = 3
            original = wave.copy()
            aligned = align_pick(wave, rate)
            self.assertLess(np.argmax(abs(aligned) > 0.3), rate * 0.005)
            self.assertEqual(aligned[0], 0)
            np.testing.assert_array_equal(wave, original)
            np.testing.assert_array_equal(aligned[-500:], wave[-500:])
            np.testing.assert_allclose(align_pick(wave * 0.01, rate), aligned * 0.01)
            for x in (wave[:10], wave * 0, np.cos(2 * np.pi * 220 * t)):
                np.testing.assert_array_equal(align_pick(x, rate), x)

    def test_short_notes_follow_measured_damping_without_amplification(self):
        t = np.arange(3200) / RATE
        dry = np.sin(2 * np.pi * 220 * t)
        muted = dry * np.exp(-14 * t)
        result = follow_decay(dry, muted, 57)
        np.testing.assert_array_equal(result[:480], dry[:480])
        self.assertLess(
            np.linalg.norm(result[-600:]), 0.25 * np.linalg.norm(dry[-600:])
        )
        self.assertTrue(np.all(abs(result) <= abs(dry)))
        np.testing.assert_allclose(result, follow_decay(dry, muted * 0.005, 57))
        for source in (
            dry,
            dry * 0,
            muted[::-1],
            np.sin(2 * np.pi * 330 * t) * np.exp(-14 * t),
        ):
            np.testing.assert_array_equal(follow_decay(dry, source, 57), dry)
        np.testing.assert_array_equal(follow_decay(muted, dry, 57), muted)

    def test_partial_fading_into_another_sound_is_not_a_mute(self):
        t = np.arange(3200) / RATE
        dry = np.sin(2 * np.pi * 220 * t)
        other = np.sin(2 * np.pi * 330 * t)
        angle = np.linspace(0, np.pi / 2, len(t))
        crossfade = dry * np.cos(angle) + other * np.sin(angle)
        np.testing.assert_array_equal(follow_decay(dry, crossfade, 57), dry)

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
