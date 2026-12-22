import unittest
from collections import Counter

import numpy as np
from fretboard import STANDARD
from lead_grips import (
    octave_reach,
    parallel_octaves,
    phrase_roles,
    reachable_changes,
    restore_backing,
    rhythm_path,
    separate_grips,
    uncross_phrase,
)
from playing_position import placements


def shape(t, *keys):
    return [(t, t + 0.3, p, 0.8) for p in keys]


class TestLeadGrips(unittest.TestCase):
    def test_dictionary_recovers_a_voice_without_inventing_missing_attacks(self):
        ticks = np.arange(0, 10, .5)
        wave = np.zeros((160000, 2))
        backing, lead = [], []
        for start in (0, 2, 4, 6):
            for j, key in enumerate((62, 64, 65)):
                t = start + j * .5
                backing.extend(shape(t, 40, 47))
                if start == 6 and j == 2:
                    continue
                hand = backing if start == 2 and j == 1 else lead
                hand.extend(shape(t, key))
                samples = np.arange(3200) / 16000
                hz = 440 * 2 ** ((key - 69) / 12)
                wave[int(t*16000):int(t*16000)+3200, 1] = np.sin(2*np.pi*hz*samples)
        parts = [sorted(backing), sorted(lead)]
        result = rhythm_path(parts, ticks, wave)
        self.assertEqual(result[1], sorted(lead + shape(2.5, 64)))
        self.assertEqual(Counter(result[0] + result[1]), Counter(backing + lead))
        self.assertEqual(rhythm_path(parts, ticks, wave, shape(2.5, 64)), parts)
        self.assertEqual(rhythm_path(parts, ticks, wave[:, ::-1]), parts)
        self.assertEqual(rhythm_path([backing, []], ticks, wave), [backing, []])

    def test_phrase_through_chord_changes_requires_acoustic_contrast(self):
        rhythm = shape(0, 40, 47) + shape(.8, 43, 50) + shape(1.6, 45, 52)
        lead = shape(.15, 62) + shape(.47, 64) + shape(1.2, 67)
        bridge = shape(.8, 65)
        t = np.arange(32000) / 16000
        base = sum(np.sin(2 * np.pi * hz * t) for hz in (98, 146.83))
        solo = np.sin(2 * np.pi * 349.23 * t)
        parts = [sorted(rhythm + bridge), lead]
        split = np.column_stack([base, solo])
        self.assertEqual(phrase_roles(parts, split, .5), [rhythm, sorted(lead + bridge)])
        common = np.column_stack([base + solo, np.zeros_like(base)])
        self.assertEqual(phrase_roles(parts, common, .5), parts)

    def test_synchronous_melody_needs_distinct_source_without_other_anchors(self):
        backing = []
        lead = []
        wave = np.zeros((32000, 2))
        t = np.arange(8000) / 16000
        for i, p in enumerate((65, 67, 69, 67)):
            backing.extend(shape(i / 2, 40, 47))
            lead.extend(shape(i / 2, p))
            for key in (40, 47, p):
                hz = 440 * 2 ** ((key - 69) / 12)
                wave[i*8000:(i+1)*8000, int(key == p)] += np.sin(2*np.pi*hz*t)
        mixed = [sorted(backing + lead), []]
        self.assertEqual(phrase_roles(mixed, wave, .5), [backing, lead])
        wave[:, 0] += wave[:, 1]
        wave[:, 1] = 0
        self.assertEqual(phrase_roles(mixed, wave, .5), mixed)

    def test_moving_inner_voice_crosses_a_repeated_grip(self):
        backing = shape(0, 40, 55, 64) + shape(.6, 40, 55, 60, 64) + shape(1.2, 40, 55, 64)
        lead = shape(.25, 59) + shape(.95, 62)
        wave = np.zeros((24000, 2))
        result = phrase_roles([backing, lead], wave, .5)
        self.assertEqual([n[2] for n in result[1]], [59, 60, 62])
        self.assertEqual(Counter(result[0] + result[1]), Counter(backing + lead))

    def test_repeated_chord_retains_an_independent_lead(self):
        backing = shape(0, 40, 55, 64) + shape(.6, 40, 55) + shape(1.2, 40, 55, 64)
        lead = shape(.6, 64)
        t = np.arange(26000) / 16000
        tone = np.sin(2 * np.pi * 329.63 * t)
        wave = np.column_stack([np.zeros_like(t), tone])
        self.assertEqual(phrase_roles([backing, lead], wave, .5), [backing, lead])
        result = phrase_roles([backing, lead], wave[:, ::-1], .5)
        self.assertFalse(result[1])
        self.assertEqual(result[0], sorted(backing + lead))

    def test_one_ringing_arpeggio_and_independent_second_source(self):
        parts = [shape(0, 40) + shape(.6, 40) + shape(1.2, 40),
                 shape(.2, 55) + shape(.4, 59) + shape(.8, 55) + shape(1., 59)]
        t = np.arange(25600) / 16000
        base = np.sin(2 * np.pi * 82.41 * t)
        top = np.sin(2 * np.pi * 196 * t) + np.sin(2 * np.pi * 246.94 * t)
        one = np.column_stack([base + top, np.zeros_like(t)])
        joined = phrase_roles(parts, one, .6)
        self.assertEqual(joined[0], sorted(parts[0] + parts[1]))
        self.assertFalse(joined[1])
        self.assertEqual(phrase_roles(parts, np.column_stack([base, top]), .6), parts)
        self.assertEqual(phrase_roles(parts, one, .6, parts[1]), parts)

    def test_crossed_octave_requires_continuity_in_both_parts(self):
        def hit(t, *keys):
            return [(t, t + 0.12, p, 0.7) for p in keys]

        for bass, chord in ((47, 55), (48, 58)):
            first = hit(0, bass, 52, chord)
            last = hit(0.3, 41, bass, 52, chord)
            low = first + hit(0.15, bass, 50, 52) + last
            high = hit(0, 60, 62) + hit(0.15, chord, 60, 62) + hit(0.3, 60, 62)
            a, b = reachable_changes((low, high))
            self.assertEqual(Counter(a + b), Counter(low + high))
            self.assertEqual(set(a) - set(low), set(hit(0.15, chord)))
            self.assertEqual(set(b) - set(high), set(hit(0.15, 50)))
            for other in (high[:-2], high[2:]):
                self.assertEqual(reachable_changes((low, other)), [low, other])
            self.assertEqual(reachable_changes((low, high), hit(0.15, 50)), [low, high])

    def test_doubled_melody_enters_only_with_a_reachable_answer(self):
        low = shape(0, 41, 47) + shape(0.15, 50, 59, 60, 62)
        high = shape(0.35, 65)
        a, b = octave_reach((low, high), 0.5)
        self.assertEqual(Counter(a + b), Counter(low + high))
        self.assertEqual(b[0], low[-1])
        ringing = shape(0, 55) + shape(0.27, 65)
        _, result = octave_reach((low, ringing), 0.5)
        self.assertIn(low[-1], result)
        duplicate = shape(0, 62) + shape(0.27, 65)
        self.assertEqual(octave_reach((low, duplicate), 0.5), (low, duplicate))
        for other in (shape(0.8, 65), shape(0.35, 76), shape(0.15, 65)):
            self.assertEqual(octave_reach((low, other), 0.5), (low, other))
        self.assertEqual(octave_reach((low, high), 0.5, low), (low, high))

    def test_repeated_octaves_need_joint_attacks_and_a_forced_shift(self):
        times = (0.0, 0.2, 0.4)
        low = [n for t in times for n in shape(t, 47, 50, 52)]
        high = [n for t in times for n in shape(t, 62)]
        self.assertEqual(octave_reach((low, high), 0.5), (low, high))
        low.extend(shape(0.6, 41, 47))
        a, b = octave_reach((low, high), 0.5)
        self.assertEqual(Counter(a + b), Counter(low + high))
        self.assertEqual([n[2] for n in b], [50, 62] * 3)
        self.assertEqual(octave_reach((low, high), 0.5, low), (low, high))
        late = [n for t in times for n in shape(t + 0.07, 62)]
        self.assertEqual(octave_reach((low, late), 0.5), (low, late))

    def test_repeated_grip_can_free_a_string_for_the_next_pick(self):
        from playable_preview import stable_octaves, verify

        setup = {"tuning": STANDARD, "capo": 0}
        for shift in (0, 1):
            notes = [
                [0, 0.15, 53, 0.7, 1, 8],
                [0, 0.15, 65, 0.7, 3, 10],
                [0.15, 0.3, 53, 0.7, 1, 8],
                [0.15, 0.4, 65, 0.7, 4, 6],
                [0.3, 0.5, 55, 0.7, 3, 0],
            ]
            for n in notes:
                n[2] += shift
            setup["capo"] = shift
            verify(notes, setup)
            stable_octaves(notes, setup)
            self.assertEqual(notes[3][4:], notes[1][4:])
            self.assertEqual(notes[4][4:], [1, 10])
            verify(notes, setup)

    def test_repeated_octaves_use_a_movable_shape(self):
        from playable_preview import Attack, plan

        seq = []
        for i, pitch in enumerate((55, 55, 54, 54)):
            t = i * 0.15
            notes = [(t, t + 0.14, q, 0.8) for q in (pitch, pitch + 12)]
            score = np.ones(88)
            seq.append(Attack(t, score, score, score, notes))
        setup = {"tuning": STANDARD, "capo": 0, "cost": 0.0}
        _, path = plan(seq, setup, preserve_ringing=True)
        for (_, a, f), (_, b, h) in path:
            self.assertEqual(abs(a - b), 2)
            self.assertTrue(f and h)
        self.assertEqual(len({(r[0][1], r[1][1]) for r in path}), 1)

    def test_octaves_follow_the_moving_voice_above_repeated_bass(self):
        for shift in (0, 3):
            bass, top = [], []
            for i, p in enumerate((54, 54, 56, 56)):
                t = i * 0.2
                bass.extend((t, t + 0.15, q + shift, 0.7) for q in (45, p))
                top.append((t, t + 0.15, p + shift + 12, 0.8))
            low, high = parallel_octaves((bass, top), 0.5)
            self.assertEqual([n[2] for n in low], [45 + shift] * 4)
            self.assertEqual(len(high), 8)
            self.assertEqual(Counter(low + high), Counter(bass + top))
            for variant in (
                [(t, e, 66 + shift, v) for t, e, _, v in top],
                [(t + 0.08, e, q, v) for t, e, q, v in top],
            ):
                self.assertEqual(
                    parallel_octaves((bass, variant), 0.5), (bass, variant)
                )
            self.assertEqual(parallel_octaves((bass, top), 0.5, bass), (bass, top))
            held = [(t, e + 0.4, q, v) for t, e, q, v in bass]
            self.assertEqual(parallel_octaves((held, top), 0.5), (held, top))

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
