import unittest

import numpy as np
from fretboard import RATE
from grip_synthesis import complete_grip, contrast, review


class SynthesisTests(unittest.TestCase):
    def setUp(self):
        self.setup = {'tuning': [40, 45, 50, 55, 59, 64], 'capo': 0}
        self.full = [
            {'string': 3, 'midi': 55, 'fret': 0},
            {'string': 2, 'midi': 59, 'fret': 0},
            {'string': 1, 'midi': 64, 'fret': 0},
        ]
        self.partial = self.full[::2]

    def test_infer_inner_string_with_capo(self):
        for capo in (0, 2, 5):
            full = [dict(n, midi=n['midi'] + capo) for n in self.full]
            result = complete_grip(
                full[::2], [full, full], dict(self.setup, capo=capo), 16 + capo, 0.9
            )
            self.assertEqual(result[59 + capo], (2, 0))

    def test_silent_boundaries(self):
        for t in (0.0, 0.5, 1.0):
            self.assertEqual(contrast(np.zeros(RATE), t, [55, 64], 59), 0.0)

    def recover(self, mode):
        t = np.arange(2 * RATE) / RATE - 1
        audio = np.zeros_like(t)
        for m in (55, 59, 64):
            if mode == 'muted' and m == 59:
                continue
            age = t + (0.12 if mode == 'ring' and m == 59 else 0.0)
            for h in range(1, 8):
                audio += (
                    np.sin(2 * np.pi * 440 * 2 ** ((m - 69) / 12) * h * age)
                    * (age >= 0)
                    * np.exp(-3 * np.maximum(age, 0))
                    / h
                )
        track = {
            'notes': [
                dict(n, tick=i * 480, ticks=240, start=s, end=s + 0.2, techniques=[])
                for i, s in enumerate((0.5, 1.0, 1.5))
                for n in (self.partial if i == 1 else self.full)
            ],
            'setup': self.setup,
        }
        frames = np.zeros((200, 177))
        frames[:, 0] = np.arange(200) / 100
        frames[100, 59 + 68] = 0.75
        frames[100:112, 59 - 20] = 0.6
        strokes, gaps, chords = (np.zeros((200, n)) for n in (3, 88, 24))
        strokes[100, 0] = gaps[100, 59 - 21] = chords[100, 16] = 0.9
        review(track, audio, frames, strokes, gaps, chords, 2.0)
        return sorted(n['midi'] for n in track['notes'] if n['tick'] == 480)

    def test_only_restore_attacked_string(self):
        self.assertEqual(self.recover('picked'), [55, 59, 64])
        self.assertEqual(self.recover('muted'), [55, 64])
        self.assertEqual(self.recover('ring'), [55, 64])
