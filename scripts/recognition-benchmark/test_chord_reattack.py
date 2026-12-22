import unittest
from unittest.mock import patch

import numpy as np
from chord_reattack import (
    apply_pairs,
    complete_brushes,
    connected_sweep,
    keep_moving_string,
    merge_sustains,
    pick_sustains,
    picking_phrases,
    restore_strings,
    rising_partials,
    sustained_decay,
)
from direct_guitar import STANDARD


class TestChordReattack(unittest.TestCase):
    def test_regular_picks_keep_the_attack_and_leave_strums_intact(self):
        t = np.arange(160000) / 16000
        x = np.sin(2 * np.pi * 220 * t)
        base = []
        for i in range(40):
            start = .2 + i * .2
            base.append((start, start + .15, 64, .8))
            x += np.sin(2 * np.pi * 329.63 * t) * ((t >= start) & (t < start + .1))
        audio = np.column_stack([x, x])
        rows = [(u, [57, 64] if i % 3 == 0 else [64],
                 {57: (.8, 0.), 64: (.8, 0.)}) for i, (u, *_) in enumerate(base)]
        obs = {"stereo": audio, "frame": np.zeros((1000, 88))}
        self.assertEqual(picking_phrases(rows, obs, independent=True), (rows, set(), False))
        selected, picks, single = picking_phrases(rows, obs)
        self.assertTrue(single)
        self.assertEqual(len(picks), len(rows))
        self.assertTrue(all(keys == [64] for _, keys, _ in selected))
        chords = [(u, [40, 47, 55, 64], {}) for u, *_ in base]
        self.assertEqual(picking_phrases(chords, obs), (chords, set(), False))
        for _, _, info in rows:
            info[57] = (.8, -.7)
        selected, _, single = picking_phrases(rows, obs)
        self.assertFalse(single)
        self.assertEqual(selected[0], rows[0])

    def test_ringing_bass_overtone_needs_its_own_attack(self):
        notes = [(t, round(t + 0.2, 2), 57, 0.8) for t in (0.1, 0.3, 0.5, 0.7)]
        notes.extend([(0.7, 0.9, 69, 0.6), (0.7, 0.9, 72, 0.8)])
        time = np.arange(16000) / 16000
        octave = np.sin(2 * np.pi * 440 * time)
        bass = np.sin(2 * np.pi * 220 * time) + 0.4 * octave
        pluck = np.sin(2 * np.pi * 523 * time) * (time >= 0.7)
        obs = {"frame": np.ones((100, 88)), "offset": np.zeros((100, 88))}
        for gain in (1.0, 0.01):
            obs["stereo"] = np.repeat(((bass + pluck) * gain)[:, None], 2, axis=1)
            merged = merge_sustains(notes, obs, [])
            self.assertEqual(merged, notes[:2] + [(0.5, 0.9, 57, 0.8), notes[-1]])
            obs["offset"][70, 57 - 21] = 0.5
            self.assertEqual(merge_sustains(notes, obs, []), merged)
            obs["offset"][70, 57 - 21] = 0.9
            self.assertEqual(merge_sustains(notes, obs, []), notes)
            obs["offset"].fill(0)
            self.assertEqual(merge_sustains(notes, obs, [(0.7, 0.9, 76, 0.7)]), notes)
            interrupted = list(notes)
            interrupted[2] = (0.5, 0.6, 57, 0.8)
            self.assertEqual(merge_sustains(interrupted, obs, []), interrupted)
            obs["stereo"][11200:] += octave[11200:, None] * gain
            self.assertIn(notes[-2], merge_sustains(notes, obs, []))

    def test_picking_over_sustained_string_keeps_separate_attacks(self):
        hand = [(t, 57, 0.8) for t in (0.1, 0.3, 0.5, 0.7)]
        hand.append((0.7, 64, 0.8))
        time = np.arange(16000) / 16000
        held = np.sin(2 * np.pi * 220 * time)
        pluck = np.sin(2 * np.pi * 330 * time) * (time >= 0.7)
        obs = {"frame": np.ones((100, 88)), "offset": np.zeros((100, 88))}
        for gain in (1.0, 0.01):
            obs["stereo"] = np.repeat(((held + pluck) * gain)[:, None], 2, axis=1)
            self.assertEqual(pick_sustains(hand, obs), hand[:3] + hand[4:])
            notes = [(t, round(t + 0.2, 2), p, v) for t, p, v in hand]
            merged = merge_sustains(notes, obs, [])
            self.assertEqual(merged[2:], [(0.5, 0.9, 57, 0.8), (0.7, 0.9, 64, 0.8)])
            notes[2] = (0.5, 0.65, 57, 0.8)
            self.assertEqual(merge_sustains(notes, obs, []), notes)
            self.assertEqual(pick_sustains(hand, obs, [(0.69, 69, 0.8)]), hand)
            repeated = [*hand, (0.8, 57, 0.7), (0.8, 64, 0.7), (0.8, 68, 0.7)]
            self.assertEqual(pick_sustains(repeated, obs), repeated)
            pairs = [
                (t, p, 0.8)
                for t, high in ((0.1, 60), (0.3, 62), (0.5, 60), (0.7, 64))
                for p in (57, high)
            ]
            self.assertEqual(pick_sustains(pairs, obs), pairs[:-2] + pairs[-1:])
            obs["offset"][68, 57 - 21] = 0.8
            self.assertEqual(pick_sustains(hand, obs), hand)
            obs["offset"].fill(0)
            obs["stereo"][11200:] += held[11200:, None] * gain
            self.assertEqual(pick_sustains(hand, obs), hand)
            # The sustained tone is wide and out of phase. A fresh centered
            # attack on the same pitch can have lower overall stereo power.
            stereo = held[:, None] * np.array([1.0, -1.0])
            stereo[11200:] *= 0.5
            stereo[11200:] += (0.4 * held[11200:] + pluck[11200:])[:, None]
            obs["stereo"] = gain * stereo
            self.assertEqual(pick_sustains(hand, obs), hand)

    def test_resolution_does_not_ring_an_open_string_over_the_next_chord(self):
        for step in (-1, 1, 3):
            notes = [
                [t, t + 0.2, p, 0.8, s, f]
                for t in (0.0, 0.2, 0.4)
                for p, s, f in ((59, 2, 9), (64, 3, 9), (68, 4, 9))
            ]
            notes[4][1] = 0.7
            notes[4][4:] = [5, 0]
            notes[7][2] += step
            notes[7][5] += step
            keep_moving_string(notes)
            if abs(step) == 1:
                self.assertEqual(notes[4], [0.2, 0.4, 64, 0.8, 3, 9])
            else:
                self.assertEqual(notes[4], [0.2, 0.7, 64, 0.8, 5, 0])

    def test_distant_bass_is_not_part_of_the_treble_brush(self):
        chord = {40, 59, 64, 68}
        self.assertEqual(connected_sweep(chord, chord, 64, STANDARD), {59, 64, 68})

    def test_split_outer_string_needs_one_raw_attack_cluster(self):
        chord = (45, 52, 57, 60, 64)
        hand = [
            (t, p, 0.7)
            for t, pitches in (
                (0.2, chord),
                (0.4, chord[:1]),
                (0.47, chord[1:]),
                (0.6, chord),
            )
            for p in pitches
        ]
        obs = dict(self.obs, frame=np.ones_like(self.on))
        self.on.fill(0)
        self.on[40, 45 - 21] = 0.75
        self.on[47, np.array(chord[1:]) - 21] = 0.64
        self.assertEqual(complete_brushes([hand, []], obs, STANDARD)[0], hand)
        self.on[44, np.array(chord[1:]) - 21] = 0.8
        for role in (0, 1):
            hands = [[], []]
            hands[role] = hand
            out = complete_brushes(hands, obs, STANDARD)
            self.assertEqual([p for t, p, _ in out[role] if t == 0.44], list(chord))
            self.assertEqual(len(out[role]), len(hand))
            hands[1 - role] = [(0.41, 71, 0.7)]
            self.assertEqual(complete_brushes(hands, obs, STANDARD), hands)

    def test_moving_note_selects_one_grip_without_blending_chords(self):
        obs = dict(
            self.obs,
            frame=np.ones_like(self.on),
            offset=np.zeros_like(self.on),
            stereo=np.zeros((16000, 2)),
        )
        old = (45, 52, 57, 60, 64)
        new = (48, 52, 55, 60, 64)
        tone = np.sin(2 * np.pi * 330 * np.arange(1280) / 16000)[:, None]
        for left, right in ((old, new), (new, old)):
            hand = [
                (t, p, 0.7)
                for t, chord in ((0.2, left), (0.4, left), (0.6, (57,)), (0.8, right))
                for p in chord
            ]
            self.on.fill(0)
            self.on[60, np.array([52, 55, 57, 60, 64]) - 21] = 0.65
            obs["stereo"][8320:9600] = tone
            obs["stereo"][9600:10880] = 0.5 * tone
            self.assertEqual(complete_brushes([hand, []], obs, STANDARD)[0], hand)
            obs["stereo"][9600:10880] = 1.5 * tone
            out = complete_brushes([hand, []], obs, STANDARD)
            self.assertEqual([p for t, p, _ in out[0] if t == 0.6], [52, 57, 60, 64])
            other = [(0.61, 60, 0.7)]
            self.assertEqual(complete_brushes([hand, other], obs, STANDARD)[0], hand)
            self.on[60, 64 - 21] = 0
            self.on[63, 64 - 21] = 0.65
            self.assertEqual(complete_brushes([hand, []], obs, STANDARD)[0], hand)

    def test_compressed_sweep_requires_stable_grip_and_main_onset(self):
        hand = [
            (t, p, 0.7)
            for t in (0.2, 0.4, 0.6, 0.8)
            for p in ((57,) if t == 0.6 else (45, 52, 57, 60, 64))
        ]
        self.on.fill(0)
        self.on[60, [52 - 21, 60 - 21, 64 - 21]] = 0.55
        obs = dict(
            self.obs,
            frame=np.ones_like(self.on),
            offset=np.zeros_like(self.on),
            stereo=np.zeros((16000, 2)),
        )
        with patch("direct_guitar.phase_attack", return_value=False):
            self.assertEqual(complete_brushes([hand, []], obs, STANDARD)[0], hand)
            self.on[60, 57 - 21] = 0.8
            out = complete_brushes([hand, []], obs, STANDARD)
            self.assertEqual([p for t, p, _ in out[0] if t == 0.6], [52, 57, 60, 64])
            changed = [n for n in hand if n[:2] != (0.8, 45)]
            self.assertEqual(complete_brushes([changed, []], obs, STANDARD)[0], changed)

    def test_pick_noise_needs_tightly_aligned_string_peaks(self):
        hand = [
            (t, p, 0.7)
            for t in (0.2, 0.4, 0.6, 0.8)
            for p in ((57,) if t == 0.6 else (52, 57, 60))
        ]
        self.on.fill(0)
        self.on[60, [52 - 21, 60 - 21]] = 0.62
        obs = dict(
            self.obs,
            frame=np.ones_like(self.on),
            offset=np.zeros_like(self.on),
            stereo=np.zeros((16000, 2)),
        )
        with patch("direct_guitar.phase_attack", return_value=False):
            self.assertEqual(complete_brushes([hand, []], obs, STANDARD)[0], hand)
            obs["stereo"][9600:9760] = np.random.default_rng(1).normal(size=(160, 2))
            out = complete_brushes([hand, []], obs, STANDARD)
            self.assertEqual([p for t, p, _ in out[0] if t == 0.6], [52, 57, 60])
            other = [(0.6, 70, 0.8)]
            self.assertEqual(complete_brushes([hand, other], obs, STANDARD)[0], hand)
            self.on[60, 60 - 21] = 0
            self.on[62, 60 - 21] = 0.62
            self.assertEqual(complete_brushes([hand, []], obs, STANDARD)[0], hand)

    def test_weak_sweep_needs_adjacent_strings_and_independent_attack(self):
        hand = [
            (t, p, 0.7)
            for t in (0.2, 0.4, 0.6, 0.8)
            for p in ((57,) if t == 0.6 else (52, 57, 60))
        ]
        self.on.fill(0)
        self.on[59, 52 - 21] = 0.36
        self.on[61, 60 - 21] = 0.33
        obs = dict(self.obs, frame=np.ones_like(self.on), stereo=np.zeros((16000, 2)))
        with patch("direct_guitar.phase_attack", side_effect=lambda _, k, p: p == 57):
            self.assertEqual(complete_brushes([hand, []], obs, STANDARD)[0], hand)
        with patch("direct_guitar.phase_attack", return_value=True):
            for role in (0, 1):
                hands = [[], []]
                hands[role] = hand
                out = complete_brushes(hands, obs, STANDARD)
                self.assertEqual([p for t, p, _ in out[role] if t == 0.6], [52, 57, 60])
                quiet = dict(obs, onset=np.zeros_like(self.on))
                sources = [quiet, quiet]
                sources[role] = obs
                split = {"sources": sources}
                self.assertEqual(complete_brushes(hands, split, STANDARD), out)
                sources.reverse()
                self.assertEqual(complete_brushes(hands, split, STANDARD), hands)
                hands[1 - role] = [(0.6, 72, 0.8)]
                self.assertEqual(complete_brushes(hands, obs, STANDARD), hands)
            self.on[61, 60 - 21] = 0
            self.on[64, 60 - 21] = 0.33
            self.assertEqual(complete_brushes([hand, []], obs, STANDARD)[0], hand)

    def test_isolated_retrigger_requires_a_break_in_the_sustain(self):
        chord = (45, 52, 57)
        hand = [
            (t, p, 0.7)
            for t in (0.2, 0.4, 0.6, 0.8)
            for p in ((52,) if t == 0.6 else chord)
        ]
        wave = np.sin(np.arange(16000) * 2 * np.pi * 165 / 16000)
        obs = {
            "frame": np.ones((100, 88)),
            "onset": np.zeros((100, 88)),
            "offset": np.zeros((100, 88)),
            "waveform": wave,
            "stereo": np.column_stack([wave, wave]),
        }
        obs["onset"][60, 31] = 0.45
        for role in (0, 1):
            hands = [[], []]
            hands[role] = hand
            kept = complete_brushes(hands, obs, STANDARD)
            self.assertEqual(kept[role], [n for n in hand if n[0] != 0.6])
            for key, value in (("offset", 0.9), ("frame", 0.1), ("onset", 0.9)):
                changed = obs[key].copy()
                changed[60, 31] = value
                self.assertEqual(
                    complete_brushes(hands, {**obs, key: changed}, STANDARD), hands
                )
            brush = obs["stereo"].copy()
            brush[9600:9760] *= 3
            self.assertEqual(
                complete_brushes(hands, dict(obs, stereo=brush), STANDARD), hands
            )

    def test_held_chord_decay_preserves_real_picks(self):
        t = np.arange(48000) / 16000
        x = np.exp(-0.55 * t) * sum(np.sin(2 * np.pi * f * t) for f in (110, 165, 220))
        keys = [45, 52, 57]
        first = [(0.15, p, 0.8) for p in keys]
        echo = (0.8, 52, 0.5)
        strike = (1.6, 52, 0.7)
        notes = first + [echo, strike]
        frame = np.zeros((300, 88))
        frame[:, np.array(keys) - 21] = 0.9
        onset = np.zeros_like(frame)
        onset[160, 52 - 21] = 0.85
        for gain in (1, 0.01):
            obs = {
                "frame": frame,
                "onset": onset,
                "stereo": np.column_stack([x, x]) * gain,
            }
            self.assertEqual(sustained_decay([notes], obs), [first + [strike]])
            second = [(1.1, p, 0.7) for p in (64, 67, 71)]
            self.assertEqual(sustained_decay([notes, second], obs), [notes, second])
            frame[110:135, 69 - 21] = 0.9
            self.assertEqual(sustained_decay([notes], obs), [notes])
            frame[:, 69 - 21] = 0
            obs["stereo"][12600:13400] *= 3
            self.assertEqual(sustained_decay([notes], obs), [notes])

    def test_partial_stroke_keeps_ringing_strings_and_protects_other_hand(self):
        hand = [
            (t, p, 0.7)
            for t in (0.2, 0.4, 0.6, 0.8)
            for p in ((52,) if t == 0.6 else (45, 52, 57, 60, 64))
        ]
        self.on.fill(0)
        obs = dict(self.obs, frame=np.ones_like(self.on), stereo=np.zeros((16000, 2)))
        with patch("direct_guitar.phase_attack", side_effect=lambda _, k, p: p == 52):
            self.on[60, 57 - 21] = 0.74
            for role in (0, 1):
                hands = [[], []]
                hands[role] = hand
                pending = [{}, {}]
                self.assertEqual(
                    complete_brushes(hands, obs, STANDARD, pairs=pending), hands
                )
                self.assertEqual(pending[role][0.6][:2], (52, 57))
                for q in (57, 69):
                    hands[1 - role] = [(0.6, q, 0.8)]
                    pending = [{}, {}]
                    complete_brushes(hands, obs, STANDARD, pairs=pending)
                    self.assertEqual(pending, [{}, {}])
            self.on.fill(0)
            self.on[63, 57 - 21] = 0.74
            pending = [{}, {}]
            complete_brushes([hand, []], obs, STANDARD, pairs=pending)
            self.assertEqual(pending, [{}, {}])

    def test_pair_needs_the_same_adjacent_strings_after_fingering(self):
        for target, expected in ((57, 1), (60, 0)):
            played = [
                [t, t + 0.4, p, 0.7, s, f]
                for t in (0.4, 0.6, 0.8)
                for p, s, f in ((52, 2, 2), (57, 3, 2), (60, 4, 1))
                if t != 0.6 or p == 52
            ]
            played[0][1] = 0.6
            apply_pairs(played, {0.6: (52, target, 0.7, 0.95)}, [])
            self.assertEqual(len(played), 7 + expected)
            self.assertEqual(played[1][1], 0.6 if expected else 0.8)
            if expected:
                self.assertEqual(played[4][:3], [0.6, 0.8, 57])

    def test_ambiguous_shared_strings_are_not_added_to_both_hands(self):
        def rhythm(solo):
            return [
                (t, p, 0.7)
                for t in (0.2, 0.4, 0.6, 0.8)
                for p in ((solo,) if t == 0.6 else sorted((solo, 57, 60)))
            ]

        hands = [rhythm(52), rhythm(64)]
        self.on.fill(0)
        self.on[60, [57 - 21, 60 - 21]] = 0.8
        obs = dict(self.obs, frame=np.ones_like(self.on), stereo=np.zeros((16000, 2)))
        with patch("direct_guitar.phase_attack", return_value=True):
            for i in (0, 1):
                solo = [hands[i], [n for n in hands[1 - i] if n[0] == 0.6]]
                self.assertEqual(
                    len(complete_brushes(solo, obs, STANDARD)[0]), len(hands[i]) + 2
                )
            self.assertEqual(complete_brushes(hands, obs, STANDARD), hands)

    def test_brush_needs_fresh_strings_and_does_not_double_a_solo(self):
        chord = (45, 52, 57, 60, 64)
        hand = [
            (t, p, 0.7)
            for t in (0.2, 0.4, 0.6, 0.8)
            for p in ((57,) if t == 0.6 else chord)
        ]
        offsets = np.zeros_like(self.on)
        obs = dict(self.obs, frame=np.ones_like(self.on), offset=offsets)
        self.on.fill(0)
        self.on[60, 52 - 21] = 0.65
        self.on[61, 60 - 21] = 0.66
        self.assertEqual(complete_brushes([hand, []], obs, STANDARD)[0], hand)
        offsets[59, 52 - 21] = 0.7
        for role in (0, 1):
            hands = [[], []]
            hands[role] = hand
            out = complete_brushes(hands, obs, STANDARD)
            self.assertEqual([p for t, p, _ in out[role] if t == 0.6], [52, 57, 60])
            hands[1 - role] = [(0.61, 72, 0.8)]
            self.assertEqual(complete_brushes(hands, obs, STANDARD), hands)
        self.on[:, 60 - 21] = 0.66
        self.assertEqual(complete_brushes([hand, []], obs, STANDARD)[0], hand)

    def test_compressed_brush_requires_phase_break_and_tight_peaks(self):
        hand = [
            (t, p, 0.7)
            for t in (0.2, 0.4, 0.6, 0.8)
            for p in ((57,) if t == 0.6 else (52, 57, 60))
        ]
        self.on.fill(0)
        obs = dict(
            self.obs,
            frame=np.ones_like(self.on),
            offset=np.zeros_like(self.on),
            stereo=np.zeros((16000, 2)),
        )
        self.on[57, 52 - 21] = self.on[63, 60 - 21] = 0.7
        with patch("direct_guitar.phase_attack", return_value=True) as phase:
            self.assertEqual(complete_brushes([hand, []], obs, STANDARD)[0], hand)
            self.on[63, 60 - 21] = 0
            self.on[60, 60 - 21] = 0.7
            out = complete_brushes([[], hand], obs, STANDARD)
            self.assertEqual([p for t, p, _ in out[1] if t == 0.6], [52, 57, 60])
            melody = [(0.61, 64, 0.7)]
            for role in (0, 1):
                hands = [hand, melody] if role == 0 else [melody, hand]
                out = complete_brushes(hands, obs, STANDARD)
                self.assertEqual(out[1 - role], melody)
                self.assertEqual([p for t, p, _ in out[role] if t == 0.6], [52, 57, 60])
            shared = [hand, [(0.61, 60, 0.7)]]
            self.assertEqual(complete_brushes(shared, obs, STANDARD), shared)
            phase.side_effect = lambda _, k, p: p == 57
            self.assertEqual(complete_brushes(hands, obs, STANDARD), hands)
            self.on[57, 52 - 21] = 0
            self.on[59, 52 - 21] = 0.7
            line = [(0.4, 65, 0.8), *melody, (0.8, 62, 0.8)]
            out = complete_brushes([hand, line], obs, STANDARD)
            self.assertEqual(out[1], line)
            self.assertEqual([p for t, p, _ in out[0] if t == 0.6], [52, 57, 60])
            change = hand[:-3] + [(0.8, p, 0.7) for p in (52, 55, 60)]
            out = complete_brushes([change, []], obs, STANDARD)
            self.assertEqual([p for t, p, _ in out[0] if t == 0.6], [52, 57, 60])
            self.on[59, 52 - 21] = 0
            self.on[56, 52 - 21] = 0.7
            self.assertEqual(complete_brushes([change, []], obs, STANDARD)[0], change)
            phase.side_effect = None
            phase.return_value = False
            self.assertEqual(complete_brushes([hand, []], obs, STANDARD)[0], hand)

    def setUp(self):
        self.hands = (
            [
                (0.2, 45, 0.8),
                (0.2, 52, 0.8),
                (0.2, 61, 0.7),
                (0.6, 45, 0.7),
                (0.6, 52, 0.7),
            ],
            [],
        )
        self.wave = np.zeros(16000, dtype="f")
        self.on = np.zeros((100, 88))
        self.on[60, 61 - 21] = 0.41
        self.obs = {"waveform": self.wave, "onset": self.on}

    def strike(self):
        phase = 2 * np.pi * 440 * 2 ** ((61 - 69) / 12) * np.arange(1280) / 16000
        self.wave[9600:10880] = sum(np.sin(h * phase) / h for h in range(1, 11))

    def test_chord_needs_both_local_attack_and_harmonics(self):
        self.assertEqual(
            restore_strings(self.hands, self.obs, 0.5, STANDARD), list(self.hands)
        )
        self.strike()
        hands = restore_strings(self.hands, self.obs, 0.5, STANDARD)
        self.assertEqual([p for t, p, v in hands[0] if t == 0.6], [45, 52, 61])
        self.assertEqual(len(self.hands[0]), 5)
        self.on.fill(0)
        self.assertEqual(
            restore_strings(self.hands, self.obs, 0.5, STANDARD), list(self.hands)
        )

    def test_no_duplicate_of_other_guitar_or_center(self):
        self.strike()
        self.hands[1].append((0.63, 61, 0.6))
        self.assertEqual(
            restore_strings(self.hands, self.obs, 0.5, STANDARD), list(self.hands)
        )
        self.hands[1].clear()
        self.assertEqual(
            restore_strings(
                self.hands, self.obs, 0.5, STANDARD, extra=[(0.6, 0.8, 61, 0.5)]
            ),
            list(self.hands),
        )

    def test_sustained_tone_and_shared_octave(self):
        self.strike()
        self.assertFalse(rising_partials(self.wave, 60, 61, {49}))
        self.wave[8320:9600] = self.wave[9600:10880]
        self.assertFalse(rising_partials(self.wave, 60, 61, {45, 52}))
        self.assertFalse(rising_partials(self.wave, 1, 61, {45, 52}))
