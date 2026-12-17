import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from fretboard import RATE
from stem_support import recover, wide_audio


class CompanionTests(unittest.TestCase):
    @patch.object(Path, 'is_file', return_value=True)
    @patch('stem_support.pcm')
    def test_wide_audio_excludes_bass_and_rejects_time_mismatch(self, read, _exists):
        raw = Path('raw.wav')
        folder = Path('stems')
        audio = np.ones((16, 2), dtype=np.float32)
        read.return_value = (None, audio)
        np.testing.assert_array_equal(wide_audio(raw, folder, 16), audio * 3)
        self.assertEqual(
            [call.args[0] for call in read.call_args_list],
            [raw, folder / 'Прочие звуки.wav', folder / 'Фортепиано.wav'],
        )
        read.side_effect = [(None, audio), (None, audio[1:])]
        self.assertIsNone(wide_audio(raw, folder, 16))

    def setUp(self):
        self.times = np.array([0.25, 0.55, 1.05, 1.35])
        self.frames = [(0, 2), (2, 4)]
        self.stem = np.zeros((2 * RATE, 2))
        for t in self.times[::2]:
            k = round(t * RATE)
            phase = 2 * np.pi * 220 * np.arange(2200) / RATE
            self.stem[k : k + len(phase)] = (np.sin(phase) + 0.6 * np.sin(2 * phase))[:, None]
        self.guitar = self.stem.copy()
        self.guitar[RATE:] = 0

    def detect(self, guitar, *aux):
        return recover(self.frames, guitar, self.times, aux)

    def test_split_harmonics_with_a_guitar_anchor(self):
        self.assertEqual(self.detect(self.guitar, self.stem, self.stem), {0: 57, 2: 57})

    def test_no_unrelated_keyboard_or_empty_mix(self):
        silence = np.zeros_like(self.stem)
        self.assertEqual(self.detect(silence, self.stem, self.stem), {})
        self.assertEqual(self.detect(self.guitar, silence, self.stem), {})
        self.assertEqual(self.detect(self.guitar), {})

    def test_no_unsupported_or_opposite_phase_repetition(self):
        self.assertEqual(self.detect(self.guitar, self.stem, self.guitar), {})
        self.assertEqual(self.detect(self.guitar, self.stem, -self.stem), {})
        self.assertEqual(self.detect(self.guitar, self.stem), {})
