import unittest

import numpy as np
from direct_guitar import attacks, releases, separate


class TestDirect(unittest.TestCase):
    def test_four_views_require_cross_confirmation_without_duplicates(self):
        from direct_guitar import merge_votes

        def layer(strength):
            f = np.zeros((100, 88))
            f[30:55, 40] = strength
            onset = np.zeros_like(f)
            onset[30, 40] = strength
            return {"frame": f, "onset": onset, "attack_evidence": np.ones(200)}

        vote = layer(.9)
        views = [vote, vote, None, vote]
        source = layer(.22)
        self.assertEqual(merge_votes([source], views[:2]), 0)
        self.assertEqual(merge_votes([source, layer(.22)], views), 0)
        self.assertEqual(merge_votes([source, layer(0)], views), 1)
        self.assertEqual(merge_votes([source], views), 0)
        self.assertEqual([(k, p) for k, p, _ in attacks(source)], [(30, 61)])
        source = layer(.22)
        source["attack_evidence"][:] = 0
        self.assertEqual(merge_votes([source], views), 0)

    def test_dual_mono_skips_redundant_inference(self):
        from direct_guitar import stereo_votes

        wave = np.arange(1024, dtype="f")
        self.assertEqual(stereo_votes(np.column_stack([wave, wave]), None, "cpu", []), 0)

    def test_bass_import_does_not_shadow_guitar_arrangement(self):
        from unittest.mock import patch

        from direct_guitar import export_score

        with patch("direct_guitar.arrange", return_value=[]) as plan:
            with self.assertRaisesRegex(ValueError, "Не удалось распознать гитару"):
                export_score({}, None, None, "test")
            plan.assert_called_once()

    def test_accompaniment_brush_does_not_end_a_moved_solo(self):
        from direct_guitar import restore_moved_releases

        backing = [(0.4, 0.6, 62, 0.7)]
        solo = [(0.2, 0.4, 62, 0.8), (0.7, 0.9, 62, 0.75)]
        cuts = {(0, 0.2, 62, 0.4): 0.8}
        out = restore_moved_releases([backing, solo], cuts)
        self.assertEqual(out[1][0][1], 0.7)
        self.assertEqual(out[0], backing)
        self.assertEqual(solo[0][1], 0.4)
        same = [sorted(backing + solo), []]
        self.assertEqual(restore_moved_releases(same, cuts), same)
        together = [[], sorted(backing + solo)]
        self.assertEqual(restore_moved_releases(together, cuts), together)

    def test_short_detour_keeps_neighboring_position_and_all_releases(self):
        from playable_preview import steady_positions, verify

        setup = {"tuning": (40, 45, 50, 55, 59, 64), "capo": 0}
        notes = [
            [0, 0.2, 62, 0.7, 4, 3],
            [0.2, 0.4, 62, 0.6, 3, 7],
            [0.4, 0.6, 61, 0.7, 4, 2],
        ]
        expected = [n[:4] for n in notes]
        steady_positions(notes, setup)
        self.assertEqual(notes[1][4:], [4, 3])
        self.assertEqual([n[:4] for n in notes], expected)
        verify(notes, setup)
        notes[1][4:] = [3, 7]
        notes[0][1] = 0.1
        notes.insert(1, [0.1, 0.4, 59, 0.7, 4, 0])
        steady_positions(notes, setup)
        self.assertEqual(notes[2][4:], [3, 7])
        verify(notes, setup)

    def test_recovery_preserves_sustains_and_existing_parts(self):
        from direct_guitar import fill_gaps

        wave = np.ones(32000)
        notes = [(t, t + 0.12, 60, 0.8) for t in (0.1, 0.3, 0.5, 0.7)]
        obs = {"waveform": np.zeros(64000), "gap_notes": [(1, wave, notes)]}
        held = (0.9, 1.2, 64, 0.7)
        first = [(2.1, 2.2, 60, 0.8)]
        result = fill_gaps((first, [held]), obs)
        self.assertEqual(result[1], [held])
        self.assertEqual([n[0] for n in result[0]], [1.3, 1.5, 1.7, 2.1])
        self.assertFalse(obs["waveform"][:20000].any())
        self.assertFalse(obs["waveform"][32000:].any())
        parts = (first, [(0.9, 1.4, 64, 0.7)])
        self.assertEqual(fill_gaps(parts, obs), parts)

    def test_acoustic_tail_stops_at_silence_or_next_attack(self):
        from direct_guitar import ringing_end

        t = np.arange(32000) / 16000
        tone = np.sin(2 * np.pi * 220 * t)
        string = (tone + 0.6 * np.sin(2 * np.pi * 440 * t)) * np.exp(-t)
        string[24000:] = 0
        for gain in (1.0, 0.01):
            stereo = np.column_stack([string, -string]) * gain
            finish = ringing_end(stereo, 0.0, 0.7, 57, 2.0)
            self.assertAlmostEqual(finish, 1.5, delta=0.12)
            self.assertLessEqual(ringing_end(stereo, 0.0, 0.7, 57, 1.2), 1.2)
            self.assertEqual(ringing_end(stereo, 0.0, 0.7, 62, 2.0), 0.7)
            self.assertEqual(ringing_end(stereo, 0.6, 0.7, 57, 2.0), 0.7)
        # A single overtone or a fresh sound after a gap cannot continue a note.
        self.assertEqual(
            ringing_end(np.column_stack([tone, tone]), 0.0, 0.7, 57, 2.0), 0.7
        )
        stereo[11200:17600] = 0
        self.assertEqual(ringing_end(stereo, 0.0, 0.7, 57, 2.0), 0.7)

    def test_restring_checks_every_later_attack_in_the_sustain(self):
        from types import SimpleNamespace

        from playable_preview import restore_sustains, verify

        setup = {"tuning": [40, 45, 50, 55, 59, 64], "capo": 0}
        played = [
            [0.0, 0.3, 52, 0.8, 2, 2],
            [0.3, 0.5, 54, 0.7, 2, 4],
            [0.6, 0.8, 52, 0.9, 2, 2],
        ]
        groups = [
            SimpleNamespace(notes=[(0.0, 1.0, 52, 0.8), *(n[:4] for n in played[1:])])
        ]
        restore_sustains(groups, played, setup)
        self.assertEqual(played[0][1], 0.3)
        played.pop()
        restore_sustains(groups, played, setup)
        self.assertEqual(played[0][1], 1.0)
        self.assertEqual(played[0][4:], [1, 7])
        verify(played, setup)

    def test_phase_restore_keeps_roles_and_skips_existing_strikes(self):
        from unittest.mock import patch

        from direct_guitar import restore_attacks

        hands = ([(1.0, 43, 0.6)], [(0.85, 68, 0.7)])
        hits = [(100, 43, 0.7), (100, 69, 0.6), (100, 70, 0.6)]
        row = (1.0, [43, 69, 70], {p: (v, 0) for _, p, v in hits})
        with (
            patch("direct_guitar.phase_attack", return_value=True),
            patch("direct_guitar.groups", return_value=[row]),
        ):
            result = restore_attacks(
                hands, {"stereo": None}, hits, [], [], [(1.01, 1.15, 70, 0.8)]
            )
        self.assertEqual(result[0], hands[0])
        self.assertEqual(result[1][:-1], hands[1])
        # The existing attack on this hand at 1.01 anchors the chord.
        self.assertEqual(result[1][-1][:2], (1.01, 69))

    def test_phase_restart_needs_local_change_on_multiple_partials(self):
        from direct_guitar import phase_attack

        t = np.arange(32000) / 16000
        for count, expected in ((1, False), (5, True)):
            wave = sum(
                np.sin(2 * np.pi * 220 * t * i + 2 * (t > 1)) / i
                for i in range(1, count + 1)
            )
            x = np.column_stack([wave, -wave]).astype("f")
            for gain in (1, 0.025):
                self.assertEqual(phase_attack(gain * x, 100, 57), expected)
                for k in range(200):
                    if abs(k - 100) < 12:
                        continue
                    self.assertFalse(phase_attack(gain * x, k, 57))

    def test_separate_hand_timing_keeps_strums_and_center_joins(self):
        from direct_guitar import groups, hand_onsets

        x = np.random.default_rng(91).normal(size=(16000, 2))
        times = {}
        hits = [(30, 45, 0.8), (32, 52, 0.9), (36, 69, 0.8), (39, 69, 0.7)]
        rows = groups({"stereo": x}, hits, attack_times=times)
        route = [([45, 52], [69]), ([], [69])]
        rhythm, lead = hand_onsets(rows, route, times)
        self.assertEqual([t for t, *_ in rhythm], [0.31, 0.31])
        self.assertEqual([t for t, *_ in lead], [0.36, 0.39])
        joined = hand_onsets(rows, route, times, [(0.32, 0.8, 64, 0.7)])
        self.assertEqual(joined[0][0][0], joined[1][0][0])
        together = hand_onsets(rows, [([45, 52, 69], []), ([69], [])], times)
        self.assertEqual([t for t, *_ in together[0]], [0.32, 0.32, 0.32, 0.39])

    def test_unplayable_split_stays_available_to_rebalance(self):
        from direct_guitar import hand_onsets
        from spatial_lead import balance_chords

        pitches = [40, 41, 47, 59]
        rows = [(0.5, pitches, {p: (0.8, 0) for p in pitches})]
        times = {0.5: {40: 49, 41: 50, 47: 50, 59: 54}}
        a, b = hand_onsets(rows, [([40, 41, 47], [59])], times)
        self.assertEqual(a[0][0], b[0][0])
        self.assertEqual(len(a) + len(b), 4)
        parts = balance_chords(
            [[(t, t + 0.5, p, v) for t, p, v in part] for part in (a, b)]
        )
        self.assertEqual([n[2] for n in parts[0]], [40])

    def test_partial_strength_tracks_played_pitch_and_is_gain_invariant(self):
        from direct_guitar import partial_strength

        t = np.arange(16000) / 16000
        x = (np.cos(t * 2 * np.pi * 440) + 0.15 * np.cos(t * 2 * np.pi * 196)).astype(
            "f"
        )
        rows = [(k / 10, [55, 69, 88], {}) for k in range(10)]
        loud = partial_strength(rows, x)
        quiet = partial_strength(rows, x / 40)
        for a, b in zip(loud, quiet, strict=True):
            self.assertGreater(a[69], a[55])
            np.testing.assert_allclose(list(a.values()), list(b.values()), atol=1e-5)
        self.assertEqual(partial_strength([], x), [])
        self.assertTrue(
            all(v == 0 for r in partial_strength(rows, x * 0) for v in r.values())
        )

    def test_one_accent_does_not_create_a_guitar(self):
        from direct_guitar import refine_voices

        rows = [(0.1, [45, 52, 59], {}), (0.5, [45, 52, 64], {})]
        route = [(k, []) for _, k, _ in rows]
        x = np.random.default_rng(9).normal(size=16000)
        self.assertEqual(refine_voices(rows, route, 0.5, x, None), route)

    def test_voice_refinement_keeps_attacks_and_requires_acoustic_support(self):
        from unittest.mock import patch

        from direct_guitar import refine_voices

        rows = [
            (j / 4, [45, 52, p], {q: (0.8, 0) for q in (45, 52, p)})
            for j, p in enumerate([64, 67, 69, 71, 72])
        ]
        original = [
            ([45, 52], [64]),
            ([45, 52, 67], []),
            ([45, 52], [69]),
            ([45, 52, 71], []),
            ([45, 52], [72]),
        ]
        proposed = [([45, 52], [keys[-1]]) for _, keys, _ in rows]
        energies = [{45: 1, 52: 1, k[-1]: 2} for _, k, _ in rows]
        energies[3][71] = 0.5
        with (
            patch("direct_guitar.partial_strength", return_value=energies),
            patch("direct_guitar.separate", return_value=proposed),
            patch("spatial_lead.chord_voices", side_effect=lambda r, v, p: v),
        ):
            actual = refine_voices(rows, original, 0.5, None, None)
            during = refine_voices(
                rows, original, 0.5, None, None, extra=[(0.2, 0.6, 70, 0.75)]
            )
            later = refine_voices(
                rows, original, 0.5, None, None, extra=[(4.0, 4.5, 70, 0.75)]
            )
        self.assertEqual(during[1], original[1])
        self.assertEqual(later, actual)
        self.assertEqual(actual[1], proposed[1])
        self.assertEqual(actual[3], original[3])
        self.assertEqual([sorted(a + b) for a, b in actual], [k for _, k, _ in rows])

    def test_quiet_continuation_and_unplayable_merge_are_preserved(self):
        from unittest.mock import patch

        from direct_guitar import refine_voices

        for dt, middle in [(0.25, ([45, 52], [64])), (0.75, ([41], [75]))]:
            route = [([45, 52], [67]), middle, ([45, 52], [69])]
            rows = [(i * dt, sorted(a + b), {}) for i, (a, b) in enumerate(route)]
            merged = [route[0], (rows[1][1], []), route[2]]
            levels = [{p: 0.1 for p in pitches} for _, pitches, _ in rows]
            with (
                patch("direct_guitar.partial_strength", return_value=levels),
                patch("direct_guitar.separate", return_value=merged),
                patch("spatial_lead.single_hand", return_value=merged),
                patch("spatial_lead.chord_voices", return_value=merged),
            ):
                self.assertEqual(refine_voices(rows, route, 0.5, None, None), route)

    def test_repluck_needs_onset_and_release_of_same_pitch(self):
        from direct_guitar import confirmed

        obs = {name: np.zeros((100, 88)) for name in ("onset", "offset", "frame")}
        obs["frame"][:] = 1
        obs["attack_evidence"] = np.zeros(200)
        obs["onset"][40, 39:42] = 0.8
        obs["offset"][38, 39] = 0.9
        obs["offset"][5, 40] = 0.9
        repeats = []
        hits = [(40, p, 0.8) for p in (60, 61, 62)]
        self.assertFalse(confirmed(obs, hits, repeats=repeats))
        self.assertEqual(repeats, hits[:1])

    def test_strum_timing_independent_of_accent(self):
        from direct_guitar import groups

        obs = {"stereo": np.random.default_rng(3).normal(size=(16000, 2))}
        for accent in [0, 2]:
            hits = [
                (40 + i * 3, p, 0.95 if i == accent else 0.6)
                for i, p in enumerate((45, 52, 57))
            ]
            self.assertEqual(groups(obs, hits)[0][:2], (0.43, [45, 52, 57]))

    def test_other_player_unison_does_not_mute_sustained_pitch(self):
        frame = np.zeros((100, 88))
        frame[10:90, 39] = 0.95
        off = np.zeros_like(frame)
        notes = [(0.1, 60, 1)]
        off[30, 39] = 0.8
        for other, expected in [
            ({(31, 60)}, 0.9),
            ({(30, 61)}, 0.3),
            ({(65, 60)}, 0.3),
        ]:
            result = releases(notes, frame, off, other_attacks=other, pulse=0.4)
            self.assertEqual(result[0][1], expected)
        off[70, 39] = 0.95
        self.assertEqual(
            releases(notes, frame, off, other_attacks={(70, 60)}, pulse=0.4)[0][1], 0.7
        )

    def test_offset_peak_before_lingering_frame(self):
        frame = np.zeros((100, 88))
        frame[10:90, 39] = 0.95
        off = np.zeros_like(frame)
        off[40, 39] = 0.8
        off[75, 40] = 0.99
        self.assertEqual(releases([(0.1, 60, 1)], frame, off), [(0.1, 0.4, 60, 1)])
        off[40, 39] = 0.1
        off[50:53, 39] = [0.55, 0.75, 0.9]
        notes = releases([(0.1, 60, 1), (0.5, 60, 1)], frame, off)
        self.assertEqual([n[1] for n in notes], [0.5, 0.9])

    def test_repeated_lead_stays_with_double_stop(self):
        for sign in (-1, 1):
            rows = []
            for i, melody in enumerate(([60], [61], [61, 66], [61], [60])):
                pitches = [45, 52, *melody]
                info = {p: (0.7, sign * (0.4 if p >= 61 else -0.4)) for p in pitches}
                rows.append((0.2 * i, pitches, info))
            route = separate(rows, 0.5)
            self.assertEqual([b for a, b in route[1:4]], [[61], [61, 66], [61]])
            self.assertTrue(all(a == [45, 52] for a, _ in route))

    def test_bass_can_ring_under_a_new_chord(self):
        from playable_preview import Attack, plan, sustain, verify

        setup = {"tuning": [40, 45, 50, 55, 59, 64], "capo": 0, "cost": 0}
        for bass in (59, 60):
            seq = [
                Attack(t, np.ones(88), None, None, [(t, e, p, 0.8) for p in keys])
                for t, e, keys in [
                    (0, 1, [bass]),
                    (0.12, 0.4, [64, 67]),
                    (0.48, 0.7, [64]),
                    (0.75, 0.9, [69]),
                ]
            ]
            _, path = plan(seq, setup, preserve_ringing=True)
            notes, cuts = sustain(seq, path)
            verify(notes, setup)
            self.assertEqual(cuts, 0)
            self.assertEqual(len(notes), 5)
            self.assertEqual(notes[0][1], 1)

    def test_open_string_does_not_reset_hand_position(self):
        from playable_preview import Attack, plan, sustain, verify

        setup = {"tuning": [40, 45, 50, 55, 59, 64], "capo": 0, "cost": 0}
        seq = [
            Attack(t, np.ones(88), None, None, [(t, t + 0.06, pitch, 0.8)])
            for t, pitch in [(0, 75), (0.08, 40), (0.15, 63)]
        ]
        _, path = plan(seq, setup, preserve_ringing=True)
        notes, _ = sustain(seq, path)
        verify(notes, setup)
        self.assertEqual([r[2] for r in notes], [75, 40, 63])
        self.assertEqual(notes[1][-1], 0)
        self.assertLessEqual(abs(notes[0][-1] - notes[2][-1]), 4)

    def test_compact_grips_preserve_high_notes(self):
        from playable_preview import Attack, plan, sustain, verify

        setup = {"tuning": [40, 45, 50, 55, 59, 64], "capo": 0, "cost": 0}
        seq = [Attack(0, np.ones(88), None, None, [(0, 1, p, 1) for p in (88, 83)])]
        _, path = plan(seq, setup, preserve_ringing=True)
        notes, _ = sustain(seq, path)
        verify(notes, setup)
        self.assertEqual(sorted(r[2] for r in notes), [83, 88])
        self.assertTrue(all(r[-1] == 24 for r in notes))

    def test_ringing_and_repluck(self):
        frame = np.zeros((150, 88))
        onset = np.zeros_like(frame)
        frame[20:120, 39] = 0.94
        onset[20, 39] = 0.8
        onset[45, 39] = 0.08
        onset[70, 39] = 0.79
        hits = attacks({"frame": frame, "onset": onset})
        self.assertEqual([(k, p) for k, p, _ in hits], [(20, 60), (70, 60)])
        notes = releases(
            [(k / 100, p, v) for k, p, v in hits], frame, np.zeros_like(frame)
        )
        self.assertEqual(sorted(n[1] for n in notes), [0.7, 1.2])

    def test_silence(self):
        x = np.zeros((120, 88))
        self.assertEqual(attacks({"frame": x, "onset": x}), [])

    def test_register_jumps_are_not_a_second_guitar(self):
        rows = [
            (i / 5, [p], {p: (0.9, 0)}) for i, p in enumerate([43, 71, 64, 76, 57, 70])
        ]
        self.assertEqual(separate(rows, 0.5), [(r[1], []) for r in rows])

    def test_moving_voice_and_static_chord(self):
        rows = [
            (i / 5, [45, 52, p], {45: (0.9, -0.6), 52: (0.9, -0.5), p: (0.8, 0.6)})
            for i, p in enumerate([72, 69, 67, 71, 72])
        ]
        self.assertEqual(separate(rows, 0.5), [([45, 52], [r[1][-1]]) for r in rows])

    def test_no_chord_expansion(self):
        rows = [(i / 4, [45, 52], {45: (0.9, 0), 52: (0.9, 0)}) for i in range(6)]
        self.assertEqual(separate(rows, 0.5), [([45, 52], [])] * 6)

    def test_no_repeated_attacks_in_smooth_swell(self):
        from direct_guitar import confirmed

        t = np.arange(32000) / 16000
        x = (np.sin(2 * np.pi * 220 * t) * np.linspace(0.05, 1, len(t))).astype("f")
        obs = {"stereo": np.column_stack([x, x]), "frame": np.ones((200, 88))}
        hits = [(i, 57, 0.8) for i in range(20, 185, 15)]
        self.assertEqual(confirmed(obs, hits), [])
        x[16000:16800] += np.random.default_rng(2).normal(0, 0.3, 800)
        obs["stereo"] = np.column_stack([x, x])
        self.assertIn((100, 57, 0.8), confirmed(obs, [(100, 57, 0.8)]))

    def test_nonfinite_output_retries_in_float(self):
        from unittest.mock import patch

        from direct_guitar import MixedBlock, infer, torch

        model = torch.nn.Sequential(MixedBlock(torch.nn.Identity()))
        good = {"frame_output": np.ones((3, 2))}
        bad = {"frame_output": np.array([np.nan])}
        with patch("direct_guitar.activations", side_effect=[bad, good]):
            self.assertIs(infer(model, np.zeros(100), "cpu"), good)
            self.assertFalse(model[0].mixed)
        with (
            patch("direct_guitar.activations", return_value=bad),
            self.assertRaises(ValueError),
        ):
            infer(model, np.zeros(100), "cpu")
