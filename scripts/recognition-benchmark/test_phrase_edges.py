import unittest

import numpy as np
from fretboard import RATE
from phrase_edges import propose


class PhraseEdgesTests(unittest.TestCase):
    pitches = np.arange(40, 84)
    time = np.arange(RATE) / RATE

    def tone(self, pitch, t):
        phase = t * 2 * np.pi * 440 * 2 ** ((pitch - 69) / 12)
        return sum(np.sin(h * phase) / h for h in range(1, 6))

    def detect(self, signal, at=0.5, gain=1):
        stereo = np.column_stack((signal, 0.8 * signal))
        return propose(stereo, stereo * gain, at, self.pitches)

    def test_attack_and_repick(self):
        t = self.time
        for m in (45, 52, 57, 62, 66, 72, 78):
            note = self.tone(m, t)
            self.assertEqual(self.detect(note * (t > 0.5)), m)
            self.assertEqual(self.detect(np.where(t < 0.5, note * 0.7, self.tone(m, t + 0.003))), m)

    def test_sustain_and_effects(self):
        t = self.time
        for m in (45, 52, 57, 62, 66, 72, 78):
            note = self.tone(m, t)
            self.assertIsNone(self.detect(note))
            self.assertIsNone(self.detect(note * np.exp(-4 * t)))
            self.assertIsNone(self.detect(note * (1 + 0.45 * np.sin(2 * np.pi * 5 * t))))
            self.assertIsNone(self.detect(self.tone(m, t + 0.00025 * np.sin(2 * np.pi * 6 * t))))

    def test_silence_and_incomplete_windows(self):
        self.assertIsNone(self.detect(np.zeros(RATE)))
        note = self.tone(57, self.time) * (self.time > 0.5)
        self.assertIsNone(self.detect(note, gain=0))
        for t in (0, 0.99):
            self.assertIsNone(self.detect(note, t))
