import unittest

import numpy as np
from spatial_lead import foreground, independent, recover


class SpatialLeadTests(unittest.TestCase):
    def test_masked_unison_requires_independent_partial_energy(self):
        from spatial_lead import remove_spill

        def channel(gain, activation):
            t = np.arange(16000) / 16000
            wave = gain * np.sin(2 * np.pi * 440 * t)
            onset = np.zeros((100, 88))
            onset[30, 48] = activation
            return {"onset": onset, "stereo": np.column_stack([wave, wave])}

        rows = [(0.3, [69], {69: (0.8, 0.0)})]
        other = channel(1, 0.9)
        self.assertEqual(remove_spill(rows, channel(0.8, 0.75), other), rows)
        self.assertEqual(remove_spill(rows, channel(0.1, 0.75), other), [])

    def test_stable_sources_preserve_channel_swap(self):
        from spatial_lead import stereo_sources

        t = np.arange(64000) / 16000
        a = sum(np.sin(2 * np.pi * f * t) for f in (110, 220, 330, 440))
        b = sum(np.cos(2 * np.pi * f * t) for f in (196, 392, 588, 784))
        mix = np.column_stack((a + 0.2 * b, 0.4 * a + b))
        for audio in (mix, mix[:, ::-1]):
            left, right = stereo_sources(audio)
            np.testing.assert_allclose(left + right, audio.mean(1), atol=1e-6)
            expected = a if audio is mix else b
            self.assertGreater(np.corrcoef(left, expected)[0, 1], 0.999)

    def test_close_stable_pans_require_a_well_conditioned_inverse(self):
        from spatial_lead import stereo_sources

        t = np.arange(64000) / 16000
        a = sum(np.sin(2 * np.pi * f * t) for f in (110, 220, 330, 440))
        b = sum(np.cos(2 * np.pi * f * t) for f in (196, 392, 588, 784))
        mix = np.column_stack((a + .88 * b, .84 * a + b))
        for audio, expected in ((mix, a), (mix[:, ::-1], b)):
            left, right = stereo_sources(audio)
            np.testing.assert_allclose(left + right, audio.mean(1), atol=1e-6)
            self.assertGreater(np.corrcoef(left, expected)[0, 1], .999)
        almost_mono = np.column_stack((a + .995 * b, .995 * a + b))
        self.assertIsNone(stereo_sources(almost_mono))

    def test_ambiguous_pan_is_not_a_second_guitar(self):
        from spatial_lead import stereo_sources

        y = np.random.default_rng(5).standard_normal(64000)
        sweep = np.repeat([0.2, 0.8], 32000)
        for x in (
            np.column_stack([y, y]),
            np.column_stack([y, 0.1 * y]),
            np.column_stack([y, np.roll(y, 400)]),
            np.column_stack([y * sweep, y * (1 - sweep)]),
            np.zeros((64000, 2)),
        ):
            self.assertIsNone(stereo_sources(x))

    def test_inner_note_needs_both_neighbors_and_matching_pan(self):
        from spatial_lead import retain_voices

        rows = [
            (i / 5, keys, {p: (0.8, 0.35) for p in keys})
            for i, keys in enumerate(([45, 62], [45, 62, 69], [45, 62]))
        ]
        route = [([45], [62]), ([45, 62], [69]), ([45], [62])]
        self.assertEqual(retain_voices(rows, route, 0.5)[1], ([45], [62, 69]))
        self.assertEqual(retain_voices(rows[:-1], route[:-1], 0.5), route[:-1])
        rows[1][2][62] = (0.8, -0.5)
        self.assertEqual(retain_voices(rows, route, 0.5), route)

    def test_redistribute_impossible_grip_without_new_attacks(self):
        from playing_position import placements
        from spatial_lead import balance_chords

        tuning = (40, 45, 50, 55, 59, 64)
        notes = [(0.1, 0.7, p, 0.65) for p in (45, 47, 49, 52, 57, 62)]
        parts = [notes[:5], notes[5:]]
        self.assertFalse(placements(tuple(n[2] for n in parts[0]), tuning, 0))
        a, b = balance_chords(parts)
        self.assertEqual(sorted(a + b), notes)
        self.assertIn(notes[0], a)
        self.assertIn(notes[-1], b)
        for part in (a, b):
            self.assertTrue(placements(tuple(n[2] for n in part), tuning, 0))
        self.assertEqual(balance_chords([notes, []]), [notes, []])

    def test_keep_playable_crossover_and_offbeat_lead(self):
        from spatial_lead import balance_chords

        parts = [[(0, 1, p, 0.6) for p in (40, 52, 64)], [(0, 1, 59, 0.8)]]
        self.assertEqual(balance_chords(parts), parts)
        parts = [[(0, 1, p, 0.6) for p in (40, 42, 45)], [(0.2, 1, 69, 0.9)]]
        self.assertEqual(balance_chords(parts), parts)

    def setUp(self):
        t = np.arange(16000) / 16000
        center = np.sin(2 * np.pi * 440 * t) + 0.3 * np.sin(2 * np.pi * 880 * t)
        side = np.sin(2 * np.pi * 110 * t)
        self.x = np.column_stack([center + side, center - side]).astype("f")
        self.obs = {"frame": np.zeros((100, 88)), "stereo": self.x}
        self.hits = [(k, 69, 0.6) for k in (10, 40, 70)]

    def test_dual_mono_and_silence(self):
        self.assertIsNone(foreground(np.repeat(self.x[:, :1], 2, axis=1)))
        self.assertIsNone(foreground(np.zeros_like(self.x)))
        self.assertFalse(independent(np.zeros_like(self.x), 10, 69))

    def test_center_is_invariant_to_channel_swap(self):
        y = foreground(self.x)
        self.assertEqual(y.shape, (len(self.x),))
        np.testing.assert_allclose(y, foreground(self.x[:, ::-1]), atol=1e-5)
        self.assertTrue(independent(self.x, 10, 69))
        self.assertFalse(independent(self.x, 10, 65))

    def test_avoid_unisons_and_lonely_hits(self):
        self.assertEqual(recover(self.obs, self.hits, []), self.hits)
        self.assertEqual(recover(self.obs, self.hits, self.hits), [])
        self.assertEqual(recover(self.obs, self.hits[:1], []), [])
        self.obs["frame"][:, 48] = 0.9
        self.assertEqual(recover(self.obs, self.hits, []), [])

    def test_masked_note_does_not_replace_existing_chord(self):
        from direct_guitar import STANDARD
        from spatial_lead import merge_voices

        rows = [(1.0, [45, 52, 57], {})]
        route = [([45, 52], [57])]
        new, lead = merge_voices(rows, route, [(1.025, 1.4, 68, 0.7)], STANDARD)
        self.assertEqual(new, [([45, 52, 57], [])])
        self.assertEqual(lead, [(1.0, 1.4, 68, 0.7)])
        self.assertEqual(route, [([45, 52], [57])])

    def test_recovered_unison_is_not_duplicated(self):
        from direct_guitar import STANDARD
        from spatial_lead import merge_voices

        _, notes = merge_voices(
            [(1.0, [45, 52], {})], [([45], [52])], [(1.0, 1.2, 52, 0.8)], STANDARD
        )
        self.assertFalse(notes)

    def test_stereo_crossover_and_swapped_channels(self):
        from spatial_lead import follow_pan

        for sign in (-1, 1):
            rows = [
                (
                    i * 0.25,
                    [45, 52, 60, 64],
                    {
                        p: (0.8, sign * (0.5 if p == 60 else -0.4))
                        for p in [45, 52, 60, 64]
                    },
                )
                for i in range(12)
            ]
            route = [([45, 52, 60], [64])] * 12
            self.assertEqual(follow_pan(rows, route), [([45, 52, 64], [60])] * 12)
            # Diffuse repeats must not erase localization of the clear attacks.
            diffuse = [(4 + i * 0.1, [57], {57: (0.7, 0.0)}) for i in range(120)]
            result = follow_pan(
                rows + diffuse, route + [([57], [])] * 120, reference=rows
            )
            self.assertEqual(result[:12], [([45, 52, 64], [60])] * 12)

    def test_mono_and_moving_instrument(self):
        from spatial_lead import follow_pan

        for pos in ([0] * 20, [-0.5] * 10 + [0.5] * 10):
            rows = [
                (i * 0.25, [45, 52], {45: (0.8, x), 52: (0.8, x)})
                for i, x in enumerate(pos)
            ]
            route = [([45, 52], [])] * 20
            self.assertEqual(follow_pan(rows, route), route)

    def test_last_pulse_is_finite(self):
        from unittest.mock import patch

        from tonal_context import context

        ticks = np.arange(17) * 0.25
        with patch("isolated_rhythm.audio_clock", return_value=ticks):
            ctx = context(np.zeros((64000 - 1, 2), dtype="f"))
        self.assertTrue(np.isfinite(ctx.evidence).all())

    def test_moving_inner_note_leaves_repeated_grip_intact(self):
        from spatial_lead import chord_voices

        shape = [45, 52, 64]
        route = [(shape, [56]), ([45, 52, 57], [64]), (shape, [59])]
        rows = [(i / 4, sorted(a + b), {}) for i, (a, b) in enumerate(route)]
        result = chord_voices(rows, route, 0.5)
        self.assertEqual(result[1], (shape, [57]))
        self.assertEqual(route[1], ([45, 52, 57], [64]))
        for (_, keys, _), (a, b) in zip(rows, result, strict=True):
            self.assertEqual(sorted(a + b), keys)
        self.assertEqual(
            chord_voices(rows, [(k, []) for _, k, _ in rows], 0.5),
            [(k, []) for _, k, _ in rows],
        )

    def test_distant_voices_do_not_split_an_isolated_chord(self):
        from spatial_lead import chord_voices

        shape = [45, 52, 64]
        route = [(shape, [56]), ([45, 52, 57, 64], []), (shape, [59])]
        rows = [(i * 4, sorted(a + b), {}) for i, (a, b) in enumerate(route)]
        self.assertEqual(chord_voices(rows, route, 0.5), route)

    def test_repeated_top_note_stays_with_playable_chord(self):
        from spatial_lead import chord_voices

        route = [([45, 52, 64], [67]), ([45, 52], [64]), ([45, 52, 64], [69])]
        rows = [(i * 0.75, sorted(a + b), {}) for i, (a, b) in enumerate(route)]
        self.assertEqual(chord_voices(rows, route, 0.5)[1], ([45, 52, 64], []))

    def test_repeated_chord_under_active_lead_preserves_line(self):
        from spatial_lead import chord_voices

        route = [([45, 52, 64], [67]), ([45, 52], [64]), ([45, 52, 64], [69])]
        rows = [(i / 4, sorted(a + b), {}) for i, (a, b) in enumerate(route)]
        self.assertEqual(chord_voices(rows, route, 0.5)[1], route[1])

    def test_transfer_must_not_create_octave_jump_in_either_part(self):
        from spatial_lead import preserve_register

        route = [([45, 52], [67]), ([46, 54], [66]), ([45, 52], [64])]
        rows = [(i / 4, sorted(a + b), {}) for i, (a, b) in enumerate(route)]
        proposal = [route[0], ([46, 66], [54]), route[2]]
        self.assertEqual(preserve_register(rows, route, proposal, 0.5), route)
        self.assertEqual(preserve_register(rows, proposal, proposal, 0.5), proposal)
        self.assertEqual(preserve_register(rows, route, proposal, 0.2), proposal)

    def test_one_double_stop_keeps_the_melody_together(self):
        from spatial_lead import single_hand

        rows = [
            (0.0, [60], {}),
            (0.2, [55, 64], {55: (0.7, 0.0), 64: (0.8, 0.0)}),
            (0.4, [67], {}),
        ]
        route = [([], [60]), ([55], [64]), ([], [67])]
        self.assertEqual(
            single_hand(rows, route, 0.5), [(keys, []) for _, keys, _ in rows]
        )

    def test_impossible_grip_does_not_split_the_rest_of_the_song(self):
        from spatial_lead import single_hand

        rows = [
            (0.0, [60], {}),
            (0.2, [41, 75], {p: (0.8, 0.0) for p in [41, 75]}),
            (0.4, [67], {}),
        ]
        route = [([], [60]), ([41], [75]), ([], [67])]
        self.assertEqual(
            single_hand(rows, route, 0.5), [([60], []), ([41], [75]), ([67], [])]
        )

    def test_independent_moving_line_stays(self):
        from spatial_lead import single_hand

        rows = [
            (i * 0.25, [45, 52, p], {q: (0.8, 0.0) for q in [45, 52, p]})
            for i, p in enumerate([64, 66, 67, 69])
        ]
        route = [([45, 52], [keys[-1]]) for _, keys, _ in rows]
        self.assertEqual(single_hand(rows, route, 0.5), route)

    def test_ringing_shapes_do_not_create_a_second_player(self):
        from spatial_lead import single_hand

        rows = [(0.1, [45, 52, 59], {}), (0.4, [67], {}), (0.7, [69], {})]
        route = [([45, 52, 59], []), ([], [67]), ([], [69])]
        for second in ([45, 52, 60], [48, 55, 60]):
            frame = np.zeros((100, 88))
            frame[10:50, np.array(rows[0][1]) - 21] = 0.85
            frame[50:90, np.array(second) - 21] = 0.85
            self.assertEqual(
                single_hand(rows, route, 0.5, frame),
                [(keys, []) for _, keys, _ in rows],
            )

    def test_lead_over_sustained_chord(self):
        from spatial_lead import single_hand

        rows = [(0.1, [45, 52, 59], {}), (0.4, [67], {}), (0.7, [69], {})]
        route = [([45, 52, 59], []), ([], [67]), ([], [69])]
        frame = np.zeros((100, 88))
        frame[10:90, [45 - 21, 52 - 21, 59 - 21]] = 0.85
        self.assertEqual(single_hand(rows, route, 0.5, frame), route)
        frame[68:70] = 0
        self.assertEqual(
            single_hand(rows, route, 0.5, frame), [(keys, []) for _, keys, _ in rows]
        )
