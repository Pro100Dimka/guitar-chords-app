import unittest

import numpy as np
from stroke_decisions import Pulse
from weak_strums import candidates, impact, shared_strings


class WeakStrumTest(unittest.TestCase):
    def setUp(self):
        self.bar = [Pulse(i, 0.25 + i * 0.125, np.ones(88), 0.9) for i in range(10)]
        self.audio = np.zeros((32000, 2))
        self.audio[16000] = 0.8
        self.empty = np.empty((0, 3))

    @staticmethod
    def chord(root, muted=False):
        return [{'techniques': ['palmMute'] if muted else [], 'midi': root + m} for m in (0, 7, 12)]

    def test_muted_attacks_require_audio_and_regular_grip(self):
        groups = {j: self.chord(44, True) for j in (0, 2, 4, 8)}

        def found():
            return [
                (d, r.tick, ms)
                for d, r, ms in candidates([self.bar], groups, 1, self.audio, self.empty)
            ]

        self.assertEqual(found(), [(2, 6, {44, 51})])
        groups[2] = self.chord(43, True)
        self.assertFalse(found())
        groups[2] = self.chord(44, True)
        self.audio[:] = 0
        self.assertFalse(found())

    def test_no_extra_octave_from_one_vote(self):
        pitches = {48, 55, 60, 64}
        votes = [pitches, pitches, pitches, pitches - {64}]
        self.assertEqual(shared_strings(votes, pitches, pitches), {48, 55, 60})
        self.assertFalse(shared_strings(votes + [{50, 57, 62}], pitches, pitches))

    def test_partial_contact_respects_ringing_strings_and_silence(self):
        groups = {j: self.chord(48) for j in (0, 1, 2, 4)}
        groups[2][-1]['techniques'] = ['letRing']
        votes = np.array(
            [(self.bar[j].time, m, 1.0) for j in groups for m in (48, 55, 60)]
            + [(self.bar[3].time, 55, 1.0)]
        )

        def found():
            return [ms for _, _, ms in candidates([self.bar], groups, 1, self.audio, votes)]

        self.assertFalse(found())
        self.audio[10000] = 0.2
        self.assertEqual(found(), [{48, 55}])
        groups[4][1]['techniques'] = ['palmMute']
        self.assertFalse(found())

    def test_no_impact_from_constant_level_or_edges(self):
        self.assertEqual(impact(np.ones(8000), 0.25), 0)
        self.assertEqual(impact(self.audio[:, 0], 0), 0)
