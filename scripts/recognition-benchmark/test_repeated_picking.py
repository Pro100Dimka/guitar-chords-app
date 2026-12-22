import unittest

import numpy as np
from fretboard import RATE
from repeated_picking import apply_runs, handoff


class RepeatedPickingTests(unittest.TestCase):
    def test_transposed_sweeps_require_local_support(self):
        for shift in (0, 3, 5):
            for direction in (1, -1):
                pitches = [50 + shift, 55 + shift, 59 + shift][::direction]
                times = np.arange(12) / 4
                groups = [(i, i + 3) for i in range(0, 12, 3)]
                votes = np.zeros((12, 128, 4))
                gaps = np.zeros((320, 88))
                for i in range(12):
                    votes[i, pitches[i % 3], :] = 1
                    if i % 3 == 0:
                        gaps[25 * i, pitches[0] - 21] = 1
                votes[2] = 0
                notes = [{'tick': i, 'midi': 70} for i in range(12)]
                setup = {'tuning': [40, 45, 50, 55, 59, 64], 'capo': 0}
                rhythm = {'notes': [{'tick': 4, 'midi': pitches[1]}]}
                score = {'tracks': [rhythm, {'notes': notes, 'setup': setup}]}
                args = (times, np.arange(12), [{'gaps': gaps}] * 4, votes, 1)
                self.assertFalse(apply_runs(score, groups[:2], *args))
                apply_runs(score, groups, *args)
                for i, n in enumerate(notes):
                    if i in (2, 4):
                        self.assertEqual(n['midi'], 70)
                    else:
                        self.assertEqual(n['midi'], pitches[i % 3])
                        self.assertEqual(setup['tuning'][-n['string']] + n['fret'], n['midi'])

    def test_sustained_note_and_repick(self):
        t = np.arange(RATE) / RATE
        tone = np.sin(2 * np.pi * 220 * t)
        rhythm = {'notes': [{'tick': 0, 'midi': 57}]}
        sources = [{'gaps': np.zeros((100, 88))}] * 4
        for gain, vote, expected in [(1, 0, {240}), (2, 0, set()), (1, 1, set())]:
            audio = np.repeat((tone * np.where(t < 0.5, 1, gain))[:, None], 2, axis=1)
            melody = {'notes': [{'tick': 240, 'midi': 57}, {'tick': 480, 'midi': 62}]}
            score = {'clock': {'pulseTicks': 480}, 'tracks': [rhythm, melody]}
            votes = np.zeros((1, 128, 4))
            votes[0, 57, 2] = vote
            self.assertEqual(
                handoff(score, audio, [(0, 1)], [0.5], [240], sources, votes), expected
            )
