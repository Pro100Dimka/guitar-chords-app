import unittest
from unittest.mock import patch

import numpy as np
from lead_mask import (
    independent_parts,
    join_single_lines,
    reconnect_repeats,
    repeated_backing,
    role_ratios,
    separate_chords,
    separate_roles,
    split_roles,
)


class LeadMaskTest(unittest.TestCase):
    def test_overlap_reconstructs_short_and_partial_windows(self):
        from scipy.signal import resample_poly

        for length in (111, 8192, 44101):
            x = np.random.default_rng(length).normal(size=(length, 2)).astype("f")
            roles = split_roles(x, 8192, lambda block: .75 * block)
            expected = resample_poly(x.mean(1), 160, 441)
            np.testing.assert_allclose(roles.sum(1), expected, atol=1e-6)
            np.testing.assert_allclose(roles[:, 1], .75 * expected, atol=1e-6)

    def test_duplicate_or_empty_estimate_does_not_create_second_part(self):
        wave = np.ones((16000, 2))
        a, b = np.zeros((2, 100, 88))
        sources = [{"frame": a}, {"frame": b}]
        a[:, 30] = b[:, 30] = 1
        self.assertFalse(independent_parts(wave, sources))
        b[:, 30] = 0
        b[:, 37] = 1
        self.assertTrue(independent_parts(wave, sources))
        wave[:, 1] = 0
        self.assertFalse(independent_parts(wave, sources))

    def test_single_line_requires_continuous_audio_on_one_side(self):
        notes = [(i / 4, i / 4 + 0.2, p, 0.6) for i, p in enumerate([60, 62, 64, 62])]
        parts = (notes[:2], notes[2:])
        wave = np.zeros((16000, 2))
        self.assertEqual(join_single_lines(parts, wave), parts)
        for t, _, p, _ in notes:
            k = round(t * 16000)
            hz = 440 * 2 ** ((p - 69) / 12)
            wave[k : k + 3200, 0] = np.sin(2 * np.pi * hz * np.arange(3200) / 16000)
        self.assertEqual(join_single_lines(parts, wave), (notes, []))
        self.assertEqual(join_single_lines(parts, wave[:, ::-1]), ([], notes))
        self.assertEqual(join_single_lines(parts, wave * 0.01), (notes, []))
        self.assertEqual(join_single_lines(parts, wave, notes[2:]), parts)
        ringing = ([(0, 0.6, 60, 0.6), notes[1]], notes[2:])
        self.assertEqual(join_single_lines(ringing, wave), ringing)
        wave[8000:] = wave[8000:, ::-1].copy()
        self.assertEqual(join_single_lines(parts, wave), parts)

    def test_repeats_follow_audible_lead_without_changing_attacks(self):
        wave = np.zeros((32000, 2))
        bass = (0.4, 0.7, 45, 0.8)
        a = (0.4, 0.56, 64, 0.7)
        b = (0.7, 0.86, 64, 0.6)
        high = [(0.1, 0.35, 62, 0.8)]
        low = [bass, a, b]

        def ratios(clip, keys):
            return np.array([0.9 if p == 64 else 0.1 for p in keys])

        with patch("lead_mask.role_ratios", side_effect=ratios):
            self.assertEqual(
                reconnect_repeats((low, high), wave), ([bass], high + [a, b])
            )
            chord = low + [(0.7, 0.8, 45, 0.8)]
            self.assertEqual(reconnect_repeats((chord, high), wave), (chord, high))
            ringing = [(0.1, 0.9, 59, 0.8)]
            self.assertEqual(
                reconnect_repeats((low, ringing), wave), ([bass], ringing + [a, b])
            )
            held = [(0.1, 0.9, 64, 0.8)]
            self.assertEqual(reconnect_repeats((low, held), wave), (low, held))
        self.assertEqual(reconnect_repeats((low, high), wave), (low, high))

    def test_repeated_voicing_needs_an_independent_melody(self):
        chord = ([45, 52, 57, 64], [])
        route = [chord, ([], [62]), ([52, 64], []), chord, ([], [65])]
        rows = [(i * 0.25, a + b, {}) for i, (a, b) in enumerate(route)]
        self.assertTrue(repeated_backing(rows, route, 2, 64))
        self.assertFalse(repeated_backing(rows[:3], route[:3], 2, 64))
        route.append(([45, 52], [64]))
        rows.append((1.25, [45, 52, 64], {}))
        self.assertFalse(repeated_backing(rows, route, 2, 64))

    def test_windows_preserve_length_and_source_order(self):
        stereo = np.ones((44100, 2), dtype=np.float32)
        out = separate_roles(stereo, 8192, lambda x: x * 0.75)
        self.assertEqual(out.shape, (16000, 2))
        np.testing.assert_allclose(out[:, 0] * 3, out[:, 1], atol=1e-5)
        with self.assertRaises(ValueError):
            separate_roles(stereo, 8192, lambda x: x * np.nan)

    def test_streaming_matches_one_pass_across_partial_windows(self):
        from concurrent.futures import ThreadPoolExecutor

        from harmonic_line import LeadProfiles, profiles, spans

        rng = np.random.default_rng(81)
        for n in (111, 44100 * 7 + 19, 4 * 132300 + 119):
            stereo = rng.normal(size=(n, 2)).astype("f")
            size = 132300 if n > 441000 else 8192

            def predict(x):
                return x[:, ::-1] * 0.8

            expected = separate_roles(stereo, size, predict)
            with ThreadPoolExecutor(2) as pool:
                lead = LeadProfiles(pool)
                actual = separate_roles(stereo, size, predict, on_ready=lead.ready)
                frames = list(lead.blocks())
            np.testing.assert_array_equal(actual, expected)
            if len(expected) < 1280:
                self.assertFalse(frames)
                continue
            for a, b in zip(frames, profiles(expected[:, 1]), strict=True):
                np.testing.assert_array_equal(a, b)
            self.assertEqual(spans(actual[:, 1], blocks=frames), spans(expected[:, 1]))

    def test_readonly_stereo_keeps_channel_order_and_rounding(self):
        from scipy.signal import resample_poly

        stereo = np.random.default_rng(3).standard_normal((44101, 2), dtype="f")
        stereo.flags.writeable = False

        def predict(batch):
            self.assertTrue(batch.flags.writeable)
            return batch[:, ::-1] * 0.7

        lead = stereo[:, ::-1] * 0.7
        expected = np.column_stack(((stereo - lead).mean(1), lead.mean(1)))
        np.testing.assert_array_equal(
            separate_roles(stereo, 4096, predict),
            resample_poly(expected, 160, 441, axis=0),
        )

    def test_contrast_is_relative_and_silence_has_no_lead(self):
        t = np.arange(1920) / 16000
        clip = np.column_stack([np.sin(2 * np.pi * f * t) for f in (110, 329.63)])
        fractions = role_ratios(clip, [45, 64])
        self.assertLess(fractions[0], fractions[1])
        np.testing.assert_allclose(fractions, role_ratios(clip / 100, [45, 64]))
        np.testing.assert_array_equal(role_ratios(clip * 0, [45, 64]), [0, 0])

    def test_moving_inner_voice_keeps_all_attacked_pitches(self):
        rows = [(i * 0.4, [45, p, 64], {}) for i, p in enumerate((55, 57, 59, 60))]
        route = [(keys, []) for _, keys, _ in rows]
        route[-1] = ([45, 60], [64])
        mask = np.zeros((32000, 2))
        with patch("lead_mask.role_ratios", return_value=np.array([0.1, 0.9, 0.2])):
            result = separate_chords(rows, route, mask, [(0.4, 0.7, 67, 1)])
            self.assertEqual(result[1], route[1])
            self.assertEqual(result[2], ([45, 64], [59]))
            self.assertEqual(result[-1], route[-1])
            for (_, pitches, _), (low, high) in zip(rows, result, strict=True):
                self.assertEqual(pitches, sorted(low + high))
            self.assertEqual(separate_chords(rows[:2], route[:2], mask), route[:2])

    def test_ambiguous_chords_do_not_split(self):
        rows = [(i * 0.4, [45, 57, 64], {}) for i in range(5)]
        route = [(keys, []) for _, keys, _ in rows]
        route[0] = ([45, 64], [57])
        mask = np.zeros((32000, 2))
        for ratios in ([0.1, 0.81, 0.79], [0.5, 0.6, 0.9], [0.1, 0.2, 0.3]):
            with patch("lead_mask.role_ratios", return_value=np.array(ratios)):
                self.assertEqual(separate_chords(rows, route, mask), route)

    def test_do_not_create_an_isolated_second_part(self):
        rows = [(i * 0.4, [45, 57, 64], {}) for i in range(5)]
        route = [(keys, []) for _, keys, _ in rows]
        with patch("lead_mask.role_ratios", return_value=np.array([0.1, 0.9, 0.2])):
            self.assertEqual(separate_chords(rows, route, np.zeros((32000, 2))), route)
