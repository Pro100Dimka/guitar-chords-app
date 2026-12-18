import unittest
from unittest.mock import patch

import numpy as np
import desktop_ensemble  # adds the shared stems directory
from rhythm_first import Timing, measure


class RhythmFirstTests(unittest.TestCase):
    def test_silence_and_partial_final_frame(self):
        for size in [160, 16001, 512 * 160 + 1]:
            result = measure(np.zeros((size, 2)), np.zeros(((size + 159) // 160, 3)))
            self.assertEqual((len(result.picks), len(result.strokes)), (0, 0))

    def test_pick_can_coincide_with_stroke(self):
        audio = np.zeros((16000, 2))
        audio[8000] = .5
        activations = np.zeros((100, 3))
        activations[50, 1] = .9
        timing = measure(audio, activations)
        np.testing.assert_allclose(timing.picks, [.5], atol=.02)
        np.testing.assert_allclose(timing.strokes, [.5])

    def test_pitch_needs_timing_and_agreement(self):
        gaps = np.zeros((100, 88))
        gaps[50, 39] = .9
        frames = np.ones((100, 157))
        frames[:, 0] = np.arange(100) / 100
        pr = [[.5, 60, .7]]
        self.assertFalse(Timing([], []).assign(frames, [], gaps, pr))
        self.assertFalse(Timing([.5], []).assign(frames, [], gaps, []))
        result = Timing([.5], [.5]).assign(frames, [], gaps, pr)
        self.assertEqual([n['midi'] for n in result], [60])

    def test_change_does_not_copy_old_figure(self):
        picking = [{'tick': t, 'midi': m, 'start': t/100} for t, m in
                   [(0, 60), (100, 64), (200, 62), (400, 65)]]
        backing = [dict(tick=t, midi=m, rhythmGrip=True) for t, m in
                   [(0, 60), (100, 60), (200, 62), (300, 62), (400, 65), (500, 65)]]
        score = dict(clock=dict(pulseTicks=100, bars=[]),
                     tracks=[dict(notes=picking), dict(notes=backing)])
        with patch('rhythm_first.written_bars', return_value=[]), patch('rhythm_first.validate'):
            Timing([4.], [0., 1., 2., 3., 4.]).review_sections(
                score, np.zeros((600,88)), [[4.,65,4.5]], [(0, 200)])
        self.assertEqual([n['tick'] for n in score['tracks'][0]['notes']], [0, 100, 400])
