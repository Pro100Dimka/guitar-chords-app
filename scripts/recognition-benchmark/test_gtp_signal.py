import unittest

import numpy as np

from gtp_effects import effects
from gtp_expand import expand
from gtp_ringing import review, ringing


class SignalTests(unittest.TestCase):
    def setUp(self):
        self.t = np.arange(16000)/16000
        angle = 2*np.pi*220*self.t
        self.tone = ((np.sin(angle)+.6*np.sin(2*angle))*np.exp(-self.t)).astype('f')
        self.notes = [[.1, 57, .5], [.5, 57, .8], [.51, 62, .9]]

    def test_ringing_under_another_pitch(self):
        kept, rejected = review(self.tone, self.notes)
        self.assertEqual(rejected, [self.notes[1]])
        self.assertEqual(len(kept), 2)

    def test_phase_or_level_change_protects_attack(self):
        for scale in (-1, 2):
            audio = self.tone.copy()
            audio[8000:] *= scale
            self.assertFalse(ringing(audio, 57, .5))
            self.assertEqual(review(audio, self.notes)[1], [])

    def test_repeated_chord_and_isolated_pick(self):
        self.assertFalse(review(self.tone, self.notes[:2])[1])
        self.assertFalse(review(self.tone, self.notes+[[.1, 62, .4]])[1])

    def test_silence_and_boundaries(self):
        self.assertFalse(ringing(np.zeros(16000), 57, .5))
        self.assertFalse(ringing(self.tone, 57, .99))
        self.assertFalse(ringing(self.tone, 57, .01))

    def test_expansion(self):
        x = np.random.default_rng(4).normal(size=32000).astype('f')
        self.assertIs(expand(x), x)
        clipped = np.clip(x, -1.5, 1.5)
        self.assertIs(expand(clipped), clipped)
        y = np.tanh(x)
        restored = expand(y)
        self.assertAlmostEqual(float(np.mean(y*y)), float(np.mean(restored**2)), places=5)
        self.assertTrue(np.all(restored*y >= 0))
        self.assertGreater(abs(restored).max(), abs(y).max())

    def test_effects_keep_length_and_energy(self):
        for y in effects(self.tone).values():
            self.assertEqual(len(y), len(self.tone))
            self.assertAlmostEqual(float(np.mean(y*y)), float(np.mean(self.tone**2)), places=5)
