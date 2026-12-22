import unittest
from copy import deepcopy
from unittest.mock import patch

import numpy as np
from joint_roles import collect, joint


class JointRolesTests(unittest.TestCase):
    def test_one_pick_only_votes_once(self):
        src = {'pred': [(0.055, 60, 0.4), (0.056, 60, 0.4), (1.4, 62, 2)]}
        votes = collect([src], np.array([0.0, 0.1]))
        self.assertEqual(votes.sum(), 1)
        self.assertEqual(votes[1, 60, 0], 1)

    def test_single_guitar_is_untouched(self):
        score = {'tracks': [{'notes': []}], 'clock': {'bars': []}}
        self.assertFalse(joint(score, np.zeros((10, 2)), []))

    def test_no_duplicate_or_unsupported_pitch(self):
        setup = {'tuning': [40, 45, 50, 55, 59, 64], 'capo': 0}
        for target in [57, 61, 65]:
            melody = [
                {'tick': i, 'midi': target - 1, 'string': 3, 'fret': target - 56}
                for i in range(3)
            ]
            rhythm = {'notes': [{'tick': 0, 'ticks': 1, 'midi': target}]}
            score = {
                'tracks': [deepcopy(rhythm), {'notes': melody, 'setup': setup}],
                'clock': {'bars': []},
            }
            source = {'pred': [(0, target, 0.2), (1, target, 1.2)], 'gaps': np.zeros((300, 88))}
            grid = (np.arange(3), np.arange(3))
            groups = [(0, 1), (1, 2), (2, 3)]
            with (
                patch('joint_roles.response_grid', return_value=grid),
                patch('joint_roles.detect_windows', return_value=groups),
                patch('joint_roles.written_bars', return_value=[]),
            ):
                changed = joint(score, np.zeros((10, 2)), [source] * 4)
            self.assertEqual(changed, [(1, target - 1, target)])
            self.assertEqual(score['tracks'][0], rhythm)
            self.assertEqual(setup['tuning'][-melody[1]['string']] + melody[1]['fret'], target)
