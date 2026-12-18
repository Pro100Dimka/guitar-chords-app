import unittest

import numpy as np
from motif_review import RATE, evidence, guard, review, sweep_candidates


class MotifTests(unittest.TestCase):
    def test_mask_damps_vocal_unison(self):
        p = np.arange(RATE) / RATE
        x = np.sin(2 * np.pi * 440 * p) * (p >= 0.5)
        clean = evidence(x, x * 0, [0.5], [69])[0, 0]
        self.assertGreater(clean, 0)
        self.assertLess(evidence(x, 10 * x, [0.5], [69])[0, 0], clean / 2)
        self.assertFalse(evidence(x * 0, x, [0.5], [69]).any())

    def test_unsupported_note_and_confirmed_repeats(self):
        p = np.arange(2 * RATE) / RATE
        x = sum(np.sin(2 * np.pi * 440 * k * p) for k in range(1, 5))
        for times, expected in [([0.5], 1), ([0.5, 0.85], 0)]:
            ns = [
                {'start': t, 'tick': int(t * 480), 'midi': 69, 'arranged': True, 'techniques': []}
                for t in times
            ]
            v = {'tracks': [{'notes': ns}]}
            self.assertEqual(
                guard(v, np.array([[1.6, 61]]), np.zeros((200, 88)), x, 6 * x, False), expected
            )

    def test_no_voice_no_edits(self):
        self.assertEqual(review({}, np.zeros(10), None, [], None, False), {})

    def test_sweep_needs_multiple_notes_and_both_neighbors(self):
        score = {
            'ppq': 480,
            'clock': {'pulseTicks': 480, 'bars': [{'beats': [0, 0.5, 1]}]},
            'tracks': [
                {'notes': []},
                {'notes': [{'start': t, 'tick': round(t * 960), 'midi': 45} for t in [0, 0.5, 1]]},
            ],
        }
        pr = np.array([[0.25, 45], [0.25, 52], [0.25, 57]])
        sw = np.ones((100, 2))
        self.assertEqual(len(list(sweep_candidates(score, pr, sw))), 1)
        self.assertFalse(list(sweep_candidates(score, pr[:2], sw)))
        self.assertFalse(list(sweep_candidates(score, pr, sw * 0)))
