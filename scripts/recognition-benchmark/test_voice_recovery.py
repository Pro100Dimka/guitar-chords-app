import unittest

import numpy as np
from voice_recovery import (
    between_notes,
    candidates,
    moving_line,
    over_held_notes,
    power_runs,
    returning_line,
)


class VoiceRecoveryTest(unittest.TestCase):
    def setUp(self):
        self.layer = {
            "continuous": np.zeros((200, 88)),
            "frame": np.zeros((200, 88)),
            "time": np.array([0.35]),
        }
        self.axis = np.arange(0, 2.1, 0.5)

    def peak(self, index, root):
        for j in [root, root + 7]:
            self.layer["continuous"][index, j] = 0.8
            self.layer["frame"][index : index + 14, j] = 0.88

    def test_ringing_pitch_is_not_reattacked(self):
        self.peak(65, 22)
        self.layer["frame"][:] = 0.88
        self.assertEqual(candidates(self.layer, 0, self.axis, 4), [])

    def test_require_real_moving_fifths(self):
        self.peak(65, 22)
        self.peak(95, 22)
        self.peak(125, 22)
        self.assertFalse(list(power_runs(candidates(self.layer, 0, self.axis, 4))))
        self.peak(152, 24)
        self.assertEqual(
            [p.key for p in power_runs(candidates(self.layer, 0, self.axis, 4))],
            [22, 22, 22, 24],
        )

    def test_lone_voice_does_not_spawn_second_staff(self):
        for i, j in enumerate([39, 41, 42]):
            self.layer["continuous"][40 + i * 22, j] = 0.7
            self.layer["frame"][40 + i * 22 : 55 + i * 22, j] = 0.9
        peaks = candidates(self.layer, 0, self.axis, 4)
        self.assertEqual(len(peaks), 3)
        self.assertEqual(
            moving_line([peaks], [self.layer], [[0, 1.0, 45, 0.5, 1, 0]], [], ["rest"]),
            [],
        )

    def test_interleaved_onset_needs_local_anchors(self):
        self.layer["continuous"][80, 42] = 0.8
        self.layer["frame"][80:100, 42] = 0.9
        p = candidates(self.layer, 0, self.axis, 4)[0]
        self.assertTrue(between_notes(p, ([0.6, 1.1], [41, 44])))
        self.assertFalse(between_notes(p, ([0.6, 1.1], [41, 56])))
        self.assertFalse(between_notes(p, ([0.6, 1.6], [41, 44])))

    def test_held_chord_and_new_voice(self):
        self.layer["frame"][:, [19, 26, 31]] = 0.95
        self.layer["continuous"][80, 42] = 0.8
        self.layer["frame"][80:100, 42] = 0.9
        self.assertEqual(
            [p.key for p in over_held_notes(self.layer, 0, self.axis, 4)], [42]
        )
        self.layer["frame"][:, 42] = 0.9
        self.assertFalse(over_held_notes(self.layer, 0, self.axis, 4))

    def test_returning_pitch_requires_separate_attacks(self):
        for i, k in enumerate([42, 44, 42, 44]):
            a = 30 + i * 30
            self.layer["continuous"][a, k] = 0.8
            self.layer["frame"][a : a + 15, k] = 0.9
        seq = candidates(self.layer, 0, self.axis, 4)
        self.assertTrue(returning_line(seq))
        seq[1].time = seq[0].time
        self.assertFalse(returning_line(seq))
