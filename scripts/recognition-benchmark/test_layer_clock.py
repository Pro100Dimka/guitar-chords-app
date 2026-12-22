import unittest

import numpy as np
from fretboard import RATE
from layer_clock import bars_from, fade_pickup, fast_grid, opening
from recurring_layer import strummed_ticks


class LayerClockTests(unittest.TestCase):
    def test_distinguish_strummed_run_from_single_notes_and_isolated_chord(self):
        def group(n):
            return [{'midi': m, 'start': 0.1} for m in range(45, 45 + n)]

        groups = {
            0: group(1),
            1: group(3),
            20: group(3),
            21: group(1),
            22: group(3),
            24: group(3),
            25: group(2),
        }
        self.assertEqual(strummed_ticks(groups, 4, np.ones((30, 3))), {20, 22, 24, 25})
        self.assertFalse(strummed_ticks(groups, 4, np.zeros((30, 3))))

    def test_picked_subdivision_keeps_performance_time(self):
        for width in [3, 4]:
            times = np.arange(25) * 0.9
            notes = [
                {'tick': t * 160, 'midi': 45 + t % (3 * width), 'ticks': 160} for t in range(72)
            ]
            clock = {
                'pulseTicks': 480,
                'bars': bars_from(times, 6, 480),
                'bpm': 67,
                'meter': [6, 4],
            }
            v = {'clock': clock, 'ppq': 480, 'tracks': [{'notes': notes}]}
            self.assertTrue(fast_grid(v))
            self.assertEqual(clock['meter'], [width, 4])
            self.assertEqual(notes[1]['ticks'], 480)
            self.assertAlmostEqual(clock['bars'][-1]['beats'][-1], times[-1])
            self.assertFalse(fast_grid(v))

    def test_swell_requires_absent_attacks(self):
        audio = np.geomspace(0.01, 1, RATE)
        first = {'pickup': True, 'beats': [0, 1], 'ticks': 480}
        tr = {'notes': [{'tick': 0, 'ticks': 240, 'start': 0.25, 'midi': 55}]}
        score = {'clock': {'bars': [first, {}]}, 'tracks': [tr]}
        self.assertFalse(fade_pickup(score, audio, np.ones((100, 88))))
        self.assertTrue(fade_pickup(score, audio, np.zeros((100, 88))))

    def test_genuine_pickup_is_unchanged(self):
        bars = [{'pickup': True, 'beats': [0, 0.5], 'tick': 0}] + [
            {'tick': 480 + j * 1920, 'beats': [0.5 + j * 2]} for j in range(16)
        ]
        self.assertFalse(
            opening({'clock': {'pulseTicks': 480, 'bars': bars, 'meter': [4, 4], 'bpm': 120}})
        )
