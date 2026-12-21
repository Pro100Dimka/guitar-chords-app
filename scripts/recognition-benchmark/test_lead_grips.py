import unittest
from collections import Counter

from fretboard import STANDARD
from lead_grips import restore_backing, separate_grips
from playing_position import placements


def shape(t, *keys):
    return [(t, t + 0.3, p, 0.8) for p in keys]


class TestLeadGrips(unittest.TestCase):
    def test_two_independent_occurrences_required(self):
        rows = [(t, [], {}) for t in (0.1, 0.5, 0.9)]
        a = ([45, 52, 57], [])
        b = ([45, 52], [57, 65])
        self.assertEqual(
            restore_backing(rows, [a, b, a], 0.5), [a, ([45, 52, 57], [65]), a]
        )
        self.assertEqual(restore_backing(rows[:2], [a, b], 0.5), [a, b])

    def test_parallel_and_repeated_notes_are_preserved(self):
        for other in ([59, 67], [57]):
            a = ([45, 52, 57], [])
            route = [a, ([45, 52], [57, 65]), a, ([], other)]
            rows = [(i * 0.25, [], {}) for i in range(4)]
            self.assertEqual(restore_backing(rows, route, 0.5), route)

    def test_sustained_solo_limits_transfer_to_a_playable_subset(self):
        low = shape(0.4, 45, 50, 52)
        held = [(0.1, 0.9, 76, 0.8)]
        high = held + shape(0.4, 54, 57, 62)
        a, b = separate_grips([low, high], foreground=held)
        self.assertEqual(Counter(a + b), Counter(low + high))
        self.assertEqual(len(b), 2)
        self.assertIn(held[0], b)
        for notes in a, b:
            self.assertTrue(placements(tuple(sorted(n[2] for n in notes)), STANDARD, 0))

    def test_no_transfer_to_distant_attack(self):
        low = shape(0.4, 45, 52)
        high = shape(0.55, 57, 65)
        self.assertEqual(
            separate_grips([low, high], foreground=shape(0.4, 72)), (low, high)
        )
