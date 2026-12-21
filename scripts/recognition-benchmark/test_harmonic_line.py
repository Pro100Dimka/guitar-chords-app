import unittest
from unittest.mock import patch

import numpy as np
from harmonic_line import complete_line, corroborated, recover_line, select, spans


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
