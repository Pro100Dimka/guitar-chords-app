import unittest
from unittest.mock import patch

import numpy as np
from bass_voicing import lower


class VoicingTests(unittest.TestCase):
    def proposals(self, pitch=44, count=3, direct=False, dead=()):
        groups = {
            t: [
                {'midi': m, 'string': s, 'start': t, 'arranged': True, 'techniques': []}
                for m, s in [(45, 5), (52, 4)]
            ]
            for t in range(count)
        }
        tune = [39, 44, 49, 54, 58, 63]
        heard = np.array([[t, m] for t in groups for m in ([44, 45] if direct else [44])])
        with (
            patch('bass_voicing.chroma', return_value=np.eye(12)[pitch % 12]),
            patch('bass_voicing.scale', return_value={8}),
        ):
            return list(lower(groups, heard, tune, None, 1, set(dead)))

    def test_requires_sustained_support(self):
        self.assertEqual([p[2:] for p in self.proposals()], [(44, 5, 0)] * 3)
        self.assertFalse(self.proposals(count=2))
        self.assertFalse(self.proposals(pitch=45))
        self.assertFalse(self.proposals(dead=[1]))
        self.assertFalse(self.proposals(direct=True))
