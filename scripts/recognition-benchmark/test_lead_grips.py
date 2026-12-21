import unittest
from collections import Counter

import numpy as np
from fretboard import STANDARD
from lead_grips import (
    reachable_changes,
    restore_backing,
    separate_grips,
    uncross_phrase,
)
from playing_position import placements


def shape(t, *keys):
    return [(t, t + 0.3, p, 0.8) for p in keys]


class TestLeadGrips(unittest.TestCase):
    def test_forced_shift_reuses_a_string_without_changing_the_music(self):
        for transpose in (0, -2):

            def hit(t, *keys, shift=transpose):
                return [(t, t + 0.12, p + shift, 0.6) for p in keys]

            left = hit(0.2, 45, 50, 52, 57, 62)
            problem = hit(0.35, 50, 52, 54)
            right = hit(0.5, 50, 57)
            low = left + problem + right
            high = hit(0.2, 54) + hit(0.35, 57, 62, 76) + hit(0.5, 78)
            a, b = reachable_changes([low, high])
            self.assertEqual(Counter(a + b), Counter(low + high))
            self.assertEqual(set(b) - set(high), {problem[-1]})
            guarded, _ = reachable_changes([low, high], problem)
            self.assertTrue(set(problem).issubset(guarded))
            self.assertEqual(
                reachable_changes([low, high], problem + high), [low, high]
            )
            self.assertEqual(reachable_changes([low, []]), [low, []])
            slow = left + hit(0.9, 50, 52, 54)
            other = hit(0.75, 54) + hit(0.9, 57, 62, 76)
            self.assertEqual(reachable_changes([slow, other]), [slow, other])

    def test_crossing_needs_bass_context_and_independent_audio(self):
        low = shape(0, 45) + shape(0.9, 59, 62) + shape(1.5, 47)
        high = shape(0.3, 61) + shape(0.6, 44) + shape(1.2, 64)
        wave = np.zeros((32000, 2))
        parts = (low, high)
        self.assertEqual(uncross_phrase(parts, wave), parts)
        wave[:, 0] = np.sin(2 * np.pi * 104 * np.arange(32000) / 16000)
        a, b = uncross_phrase(parts, wave)
        self.assertEqual([n[2] for n in b], [61, 62, 64])
        self.assertEqual(Counter(a + b), Counter(low + high))
        self.assertEqual(uncross_phrase(parts, wave[:, ::-1]), parts)
        self.assertEqual(uncross_phrase(parts, wave, high), parts)
        self.assertEqual(uncross_phrase((low[1:], high), wave), (low[1:], high))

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
