import unittest
from unittest.mock import patch

import numpy as np
from harmonic_line import (
    complete_line,
    corroborated,
    masked_phrases,
    profiles,
    recover_line,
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
