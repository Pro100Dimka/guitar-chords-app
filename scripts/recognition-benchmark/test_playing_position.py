import unittest

from playing_position import STANDARD, arrange


def track(tuning, entries):
    return {
        'setup': {'tuning': list(tuning), 'capo': 0},
        'notes': [
            {
                'midi': tuning[6 - s] + f,
                'string': s,
                'fret': f,
                'tick': i * 480,
                'ticks': 480,
                'start': i * 0.2,
                'end': i * 0.2 + 0.19,
                'techniques': [],
            }
            for i, s, f in entries
        ],
    }


class PositionTests(unittest.TestCase):
    def test_standard_first(self):
        part = track([x - 2 for x in STANDARD], [(0, 6, 2), (1, 5, 2), (2, 4, 2)])
        arrange(part)
        self.assertEqual(tuple(part['setup']['tuning']), STANDARD)
        self.assertEqual([n['midi'] for n in part['notes']], [40, 45, 50])

    def test_bass_out_of_range(self):
        low = (38, *STANDARD[1:])
        part = track(low, [(0, 6, 0), (1, 6, 2)])
        arrange(part)
        self.assertEqual(tuple(part['setup']['tuning']), low)

    def test_repeated_pitch(self):
        part = track(STANDARD, [(0, 5, 10), (1, 4, 5), (2, 5, 10), (3, 4, 5)])
        arrange(part)
        self.assertEqual(len({n['string'] for n in part['notes']}), 1)

    def test_held_unison(self):
        part = track([x - 2 for x in STANDARD], [(0, 4, 0), (1, 6, 10), (1, 5, 12)])
        part['notes'][0].update(end=0.5, ticks=1440)
        arrange(part)
        self.assertEqual(part['setup']['tuning'][0], 38)
        self.assertEqual(part['notes'][0]['ticks'], 1440)
        self.assertEqual(len({n['string'] for n in part['notes']}), 3)
