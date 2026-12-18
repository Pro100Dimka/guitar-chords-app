import unittest
from collections import Counter

from compare_guitar_xml import compare


class ErrorBreakdown(unittest.TestCase):
    def test_shared_attacks_count_each_unison_once(self):
        reference = {
            (1, 0): Counter([40, 40, 52]),
            (1, 1): Counter([45]),
            (1, 2): Counter([55, 59]),
        }
        output = {
            (1, 0): Counter([40, 41]),
            (1, 1): Counter([45, 52, 57]),
            (1, 3): Counter([55, 59]),
        }
        result = compare(reference, output)
        self.assertEqual(result['matches'], 2)
        self.assertEqual(result['pitch_substitutions'], 1)
        self.assertEqual(result['surplus_in_chords'], 2)
        self.assertEqual(result['shortage_in_chords'], 1)
        self.assertEqual(result['notes_on_extra_attacks'], 2)
        self.assertEqual(result['notes_on_missed_attacks'], 2)
        self.assertEqual(result['extra'], 5)
        self.assertEqual(result['missing'], 4)
        self.assertEqual(result['single_as_chord'], 1)

    def test_substitution_and_chord_reduction(self):
        a = {(2, 0): Counter([40, 47, 52])}
        b = {(2, 0): Counter([64])}
        result = compare(a, b)
        self.assertEqual(result['chord_as_single'], 1)
        self.assertEqual(result['pitch_substitutions'], 1)
        self.assertEqual(result['shortage_in_chords'], 2)
        self.assertEqual(compare(a, {})['notes_on_missed_attacks'], 3)
        self.assertEqual(compare({}, b)['notes_on_extra_attacks'], 1)
