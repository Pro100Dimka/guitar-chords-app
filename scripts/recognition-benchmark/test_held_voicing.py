import unittest
from unittest.mock import patch

import numpy as np
from held_voicing import decode, review


class HeldVoicing(unittest.TestCase):
    def test_ambiguous_stroke_and_change(self):
        a, b = (40, 47, 52, 55, 59, 64), (45, 52, 57, 60, 64)
        opts = [[(0, 0, m) for m in shape] for shape in [a, b]]
        gs = [[{'midi': m} for m in row] for row in [a, a, (52, 64), a, b, b, b]]
        self.assertEqual(decode(gs, opts), [0, 0, 0, 0, 1, 1, 1])

    def setup_score(self):
        bars = [
            {'tick': k * 1920, 'ticks': 1920, 'beats': list(range(k * 4, k * 4 + 5))}
            for k in range(2)
        ]
        tune = [40, 45, 50, 55, 59, 64]
        notes = [
            {
                'midi': tune[s] + f,
                'string': 6 - s,
                'fret': f,
                'start': t,
                'end': t + 0.4,
                'tick': t * 480,
                'ticks': 240,
                'techniques': [],
                'kind': 'strum',
            }
            for t in range(2, 6)
            for s, f in enumerate([0, 2, 2, 0, 0, 0])
            if t != 4 or s != 2
        ]
        return {
            'duration': 8,
            'ppq': 480,
            'clock': {'bars': bars},
            'tracks': [{'setup': {'tuning': tune, 'capo': 0}, 'notes': notes}],
        }

    def test_cross_bar(self):
        for strength, arranged, expected in [(1, False, 1), (0, False, 0), (1, True, 0)]:
            v = self.setup_score()
            for n in v['tracks'][0]['notes']:
                n['arranged'] = arranged
            with patch('drive_strums.evidence', return_value=([strength] * 4, None)):
                self.assertEqual(review(v, 0, np.ones(100)), expected)
            notes = v['tracks'][0]['notes']
            self.assertEqual(sum(n['midi'] == 52 and n['tick'] == 1920 for n in notes), expected)
            self.assertEqual(len(notes), 23 + expected)
