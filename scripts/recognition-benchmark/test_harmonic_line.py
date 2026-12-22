import unittest
from unittest.mock import patch

import numpy as np
from harmonic_line import (
    complete_line,
    corroborated,
    filtered_strings,
    masked_phrases,
    profiles,
    recover_line,
    restore_filtered,
    returning_tail,
    select,
    spans,
)


def signal(pitches):
    chunks = []
    for pitch in pitches:
        phase = 2 * np.pi * 440 * 2 ** ((pitch - 69) / 12) * np.arange(6400) / 16000
        wave = (
            np.sin(phase) * 0.65
            + np.sin(phase * 3)
            + 0.5 * np.sin(phase * 4)
            + 0.25 * np.sin(phase * 5)
        )
        chunks.append(wave)
    return np.repeat(np.concatenate(chunks)[:, None], 2, axis=1).astype("f")


class TestHarmonicLine(unittest.TestCase):
    def test_filtered_bends_require_audible_odd_and_even_partials(self):
        def phrase(keys, partials):
            wave = np.zeros((32000, 2), "f")
            time = np.arange(5600) / 16000
            for i, key in enumerate(keys):
                bend = 0.6 * np.sin(time * np.pi / 0.35) ** 2
                phase = (
                    2 * np.pi * np.cumsum(440 * 2 ** ((key - 69 + bend) / 12)) / 16000
                )
                start = 2400 + i * 7200
                wave[start : start + len(time), 1] = sum(
                    np.sin(phase * n) for n in partials
                )
            return wave

        for keys in ((65, 62, 65), (60, 64, 62)):
            wave = phrase(keys, (3, 4, 5, 7, 8))
            for gain in (0.01, 1):
                rows = list(filtered_strings(wave * gain))
                self.assertEqual(tuple(n[2] for n in rows), keys)
                np.testing.assert_allclose(
                    [n[0] for n in rows], [0.15, 0.6, 1.05], atol=0.02
                )
                for _, _, _, _, curve in rows:
                    self.assertGreater(np.ptp(curve), 0.4)
            for partials in ((1, 2, 3, 4, 5), (4, 6, 8), (5,)):
                self.assertFalse(list(filtered_strings(phrase(keys, partials))))
            self.assertFalse(list(filtered_strings(wave[:, ::-1])))

    def test_filtered_phrase_preserves_independent_attacks(self):
        anchor = (0.2, 0.7, 65, np.array([0.24, 0.50, 0.64]), np.array([0, 0.7, 0]))
        low = [(0.1, 0.18, 45, 0.7)]
        high = [(0.24, 0.39, 54, 0.6), (0.72, 0.85, 67, 0.7)]
        wave = np.zeros((16000, 2))
        wave[:, 0] = np.sin(2 * np.pi * 185 * np.arange(len(wave)) / 16000)
        previous = (0.01, 0.06, 64, np.array([0.03]), np.array([0.0]))
        with patch("harmonic_line.filtered_strings", return_value=[anchor]):
            self.assertEqual(restore_filtered([low, high], wave, (), {}), (low, high))
        with patch("harmonic_line.filtered_strings", return_value=[previous, anchor]):
            curves = {}
            a, b = restore_filtered([low, high], wave, (), curves)
            self.assertEqual(a, low + high[:1])
            self.assertEqual(b[0][:3], (0.2, 0.7, 65))
            self.assertIn((0.2, 65), curves)
            for protected, roles in ((high, wave), ((), wave[:, ::-1])):
                self.assertEqual(
                    restore_filtered([low, high], roles, protected, {}), (low, high)
                )

    def test_bend_tail_requires_audible_return_before_the_next_pick(self):
        wave = np.zeros((16000, 2))
        phase = 2 * np.pi * 220 * np.arange(8000) / 16000
        wave[:8000, 1] = np.sin(phase * 5) + 0.6 * np.sin(phase * 4)
        self.assertEqual(returning_tail(wave, 0.2, 0.4, 57), 0.4)
        self.assertLess(returning_tail(wave, 0.2, 0.9, 57), 0.56)
        self.assertEqual(returning_tail(wave, 0.2, 0.4, 58), 0.2)

    def test_mono_lead_preserves_stereo_features_including_last_block(self):
        mono = signal([55, 61, 73, 59, 88, 62, 60, 67])[:, 0]
        duplicate = np.column_stack((mono, mono))
        for actual, expected in zip(profiles(mono), profiles(duplicate), strict=True):
            np.testing.assert_array_equal(actual, expected)
        self.assertEqual(spans(mono), spans(duplicate))

    def test_linked_phrase_reassigns_only_measured_notes(self):
        from harmonic_line import link_attacks

        melody = [(0.12, 0.35, 64, 0.6), (0.53, 0.7, 66, 0.7)]
        low = sorted(self.backing + melody)
        high = [(1.0, 1.2, 67, 0.6)]
        group = [(0.1, 0.4, 64), (0.5, 0.7, 66), (0.75, 0.9, 68)]
        wave = self.audio
        with patch("lead_mask.role_ratios", return_value=[0.2]):
            result = link_attacks([low, high], [group], wave, wave)
            self.assertEqual(result, (self.backing, melody + high))
            self.assertEqual(sorted(result[0] + result[1]), sorted(low + high))
            self.assertEqual(
                link_attacks([melody, high], [group], wave, wave), (melody, high)
            )
            held = [(0.0, 1.0, 64, 0.8)]
            quiet = np.zeros_like(wave)
            self.assertEqual(
                link_attacks([low, held], [group], wave, quiet)[1][0], held[0]
            )
            with patch("harmonic_line.corroborated", return_value=True):
                self.assertEqual(
                    link_attacks([low, held], [group], wave, wave)[1],
                    [(0.0, 0.12, 64, 0.8), *melody],
                )
        with patch("lead_mask.role_ratios", return_value=[0.9]):
            self.assertEqual(
                link_attacks([low, high], [group], wave, wave), (low, high)
            )

    def test_fast_phrase_can_be_masked_at_the_pick(self):
        wave = np.zeros((14400, 2))
        events = [
            (t, t + 0.25, p, 10, 0.65, 0.6, 0.1, t, t + 0.25)
            for t, p in [(0.0, 60), (0.25, 62), (0.5, 64)]
        ]

        def decode(ratios):
            with (
                patch("harmonic_line.spans", return_value=events),
                patch(
                    "lead_mask.role_ratios", side_effect=lambda *args: [next(ratios)]
                ),
            ):
                links = []
                self.assertFalse(masked_phrases(wave, links=links))
                return links

        phrase = decode(iter([0.9, 0.2, 0.8, 0.9, 0.8, 0.7, 0.9]))
        self.assertEqual([n[2] for n in phrase[0]], [60, 62, 64])
        self.assertFalse(decode(iter([0.9, 0.2, 0.2, 0.9, 0.2, 0.2, 0.9])))
        self.assertFalse(decode(iter([0.6] * 15)))

    def setUp(self):
        self.notes = [72, 75, 77, 75]
        self.audio = signal(self.notes)
        self.backing = [(t, t + 0.25, 48, 0.6) for t in (0.1, 0.5, 0.9, 1.3)]
        self.parts = [self.backing, [(2.0, 2.2, 69, 0.6)]]

    def test_no_pitch_from_silence_or_one_ringing_tone(self):
        self.assertFalse(spans(self.audio[:300]))
        self.assertFalse(select(spans(self.audio * 0)))
        self.assertFalse(select(spans(signal([65] * 5))))

    def test_harmonic_contour_is_gain_independent(self):
        for gain in (1, 0.01):
            line = select(spans(self.audio * gain))
            self.assertEqual([[n[2] for n in group] for group in line], [self.notes])
            self.assertTrue(all(t < e for t, e, *_ in line[0]))

    def test_high_attack_needs_a_rise_in_the_original_guitar(self):
        self.assertFalse(corroborated(self.audio * 0, 0.4, 75))
        self.assertFalse(corroborated(self.audio, 0.2, 72))
        self.assertTrue(corroborated(self.audio * 0.01, 0.4, 75))

    def test_mask_cannot_invent_notes_in_a_silent_source(self):
        wave = np.column_stack([np.zeros(len(self.audio)), self.audio[:, 0]])
        low, high = complete_line(self.parts, self.audio * 0, wave)
        self.assertEqual(low, self.backing)
        self.assertEqual(high, self.parts[1])

    def test_rescue_preserves_repick_and_existing_attack(self):
        note = (0.4, 0.6, 75, 0.84)
        repeat = (0.7, 0.78, 75, 0.53)
        low = sorted(self.backing + [note, repeat])
        group = [
            (t, t + 0.4, p, 9, 0.7, 0.6, 0.1)
            for t, p in [(0.4, 75), (0.8, 77), (1.2, 75)]
        ]
        with patch("harmonic_line.masked_phrases", return_value=[group]):
            rhythm, lead = complete_line([low, self.parts[1]], self.audio, self.audio)
            self.assertIn(repeat, rhythm)
            self.assertNotIn(note, rhythm)
            self.assertEqual(lead[0], (0.4, 0.7, 75, 0.84))
            self.assertEqual([n[2] for n in lead], [75, 77, 75, 69])
            self.assertEqual(
                complete_line([rhythm, lead], self.audio, self.audio), (rhythm, lead)
            )

    def test_foreground_requires_backing_and_respects_other_source(self):
        low, high = recover_line(self.parts, self.audio)
        self.assertEqual(low, self.backing)
        self.assertEqual([n[2] for n in high[:-1]], self.notes)
        self.assertEqual(
            recover_line(self.parts, self.audio, [(0.2, 0.4, 71, 0.6)]), self.parts
        )
        empty = [self.backing, []]
        self.assertEqual(recover_line(empty, self.audio), empty)
        self.assertEqual(recover_line([low, high], self.audio), [low, high])
