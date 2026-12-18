import unittest

from recurring_layer import find_figure
from strum_contacts import choose, refinger


class FigureTests(unittest.TestCase):
    def test_nonzero_offset_and_transposition(self):
        for delta in (-5, 2):
            notes = [
                {'tick': 480 + j * 240, 'midi': m + delta}
                for j, m in enumerate([45, 52, 60, 55] * 3)
            ]
            d, offset, pattern = find_figure(notes, 480, 84)
            self.assertEqual((d, offset, len(pattern)), (24, -12, 4))
            self.assertIsNone(find_figure(notes + notes, 480, 84))


class ContactTests(unittest.TestCase):
    def test_repeated_voice_requires_different_basses(self):
        for top in (57, 61, 65):
            a = (top - 14, top - 7, top - 2, top)
            b = (top - 19, top - 12, top - 7, top - 3, top)
            hits = dict(enumerate([a, b, a, b, a, b, a[:3]]))
            self.assertIn((6, a), list(choose(hits, 4)))
            self.assertFalse(list(choose(dict(enumerate([a] * 6 + [a[:3]])), 4)))
            hits[6] = a[:2]
            self.assertFalse(list(choose(hits, 4)))

    def test_distinct_strings_required_for_unison(self):
        n = {
            'midi': 59,
            'string': 2,
            'fret': 0,
            'tick': 0,
            'ticks': 4,
            'start': 0,
            'end': 1,
            'techniques': [],
        }
        g = [n]
        peer = [n, dict(n, string=3, fret=4)]
        self.assertIsNone(refinger({0: g}, g, peer, set()))
        self.assertIsNone(refinger({0: g}, g, [n, n], set(), allow_unison=True))
        self.assertEqual(len(refinger({0: g}, g, peer, set(), allow_unison=True)), 2)

    def test_same_string_preserves_ring_and_duration(self):
        g = [
            {
                'midi': 59,
                'string': 2,
                'fret': 0,
                'tick': 0,
                'ticks': 4,
                'start': 0,
                'end': 1,
                'techniques': ['letRing'],
            },
            {
                'midi': 64,
                'string': 1,
                'fret': 0,
                'tick': 0,
                'ticks': 2,
                'start': 0,
                'end': 0.5,
                'techniques': [],
            },
        ]
        result = refinger({0: g}, g, [dict(g[0], midi=60, fret=1), g[1]], set(), keep_strings=True)
        self.assertEqual(result[0]['techniques'], ['letRing'])
        self.assertEqual((result[0]['ticks'], result[0]['end']), (4, 1))
