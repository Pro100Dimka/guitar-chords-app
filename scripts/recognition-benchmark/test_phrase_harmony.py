import unittest
from collections import Counter

from phrase_harmony import propose, sequence


class HarmonyTest(unittest.TestCase):
    def test_transpose_and_keep_harmonic_change(self):
        for shift in range(12):
            first = {48 + shift, 52 + shift, 55 + shift}
            other = {50 + shift, 53 + shift, 57 + shift}
            chords = [first] * 5 + [other] * 5
            heard = chords.copy()
            heard[2] = other
            self.assertEqual(sequence(chords, heard, None), [{m % 12 for m in c} for c in chords])

    def test_inner_string_needs_local_and_phrase_support(self):
        group = [
            {'midi': m, 'string': s, 'fret': f, 'arranged': True}
            for s, m, f in [(6, 45, 5), (5, 52, 7), (4, 57, 7), (1, 69, 5)]
        ]

        def pick(count, now):
            return [
                n['midi']
                for n in propose(
                    group, {9, 1, 4}, Counter({61: count}), 4, now, [40, 45, 50, 55, 59, 64]
                )
            ]

        self.assertEqual(pick(4, set()), [45, 52, 57])
        self.assertEqual(pick(1, {61}), [45, 52, 57])
        self.assertEqual(pick(3, {61}), [45, 52, 57, 61])
        group[-1]['arranged'] = False
        self.assertEqual(pick(3, {61}), [45, 52, 57, 69])

    def test_adjacent_strings_preserved(self):
        group = [
            {'midi': m, 'string': s, 'fret': f, 'arranged': True}
            for s, m, f in [(6, 40, 0), (5, 47, 2), (4, 52, 2)]
        ]
        self.assertEqual(propose(group, {4, 7, 11}, Counter(), 4, set(), []), group)
