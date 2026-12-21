import unittest
from unittest.mock import patch

import numpy as np
from guitar_types import WINDOW, split
from note_comparison import infer, mono, output_audio, releases
from playable_preview import Attack, arrange, sustain
from tonal_context import CHORDS, LABELS, SCALES, Context, harmonize, meter


class BatchTests(unittest.TestCase):
    def test_zero_batch_rejected(self):
        from note_comparison import activations

        with self.assertRaises(ValueError):
            activations(None, np.ones(160000), "cpu", batch_size=0)

    def test_retry_preserves_order_and_partial_last_window(self):
        import torch
        from note_comparison import activations

        signal = np.arange(780001, dtype=np.float32)
        calls = []

        def predict(batch):
            calls.append(len(batch))
            if len(calls) == 2:
                raise torch.cuda.OutOfMemoryError
            return {"pitch": batch[:, ::160]}

        with patch.object(torch.Tensor, "to", lambda tensor, _: tensor):
            got = activations(predict, signal, "cuda", batch_size=4)
        self.assertEqual(calls, [4, 4, 2, 2, 1])
        np.testing.assert_array_equal(
            got["pitch"], signal[: len(signal) // 160 * 160 : 160]
        )

    def test_one_window_failure_propagates(self):
        import torch
        from note_comparison import activations

        with (
            patch.object(torch.Tensor, "to", lambda tensor, _: tensor),
            self.assertRaises(torch.cuda.OutOfMemoryError),
        ):
            activations(
                lambda _: self.fail_oom(), np.ones(160000), "cuda", batch_size=16
            )

    @staticmethod
    def fail_oom():
        import torch

        raise torch.cuda.OutOfMemoryError


class FingeringTest(unittest.TestCase):
    def group(self, t, keys):
        return Attack(
            t, np.ones(88), np.ones(88), np.ones(88), [(t, t + 1, p, 0.7) for p in keys]
        )

    def test_transfer_requires_evidence_and_free_string(self):
        for confirmed in (False, True):
            source = self.group(0, [40, 41])
            source.score[20] = 2
            target = self.group(0, [64])
            target.onset[19] = float(confirmed)
            first, second = arrange([[source], [target]], None)
            self.assertEqual([n[2] for n in first], [41])
            self.assertEqual(len(second), 1 + int(confirmed))

    def test_retire_only_occupied_string(self):
        groups = [self.group(0, [40, 64]), self.group(0.25, [41])]
        notes, cuts = sustain(groups, [[(0, 0, 0), (1, 5, 0)], [(0, 0, 1)]])
        self.assertEqual(cuts, 1)
        self.assertEqual([n[1] for n in notes], [0.25, 1, 1.25])

    def test_delay_and_release_keep_attack_identity(self):
        frame = np.zeros((100, 88))
        frame[20:70, [19, 26]] = 1
        onset = np.zeros_like(frame)
        onset[20, 19] = onset[23, 26] = 1
        pred = {
            "frame_output": frame,
            "reg_onset_output": onset,
            "velocity_output": frame,
            "reg_offset_output": np.zeros_like(frame),
        }
        groups = []
        with patch("note_comparison.activations", return_value=pred):
            infer(
                np.zeros(16000),
                [(0.2, 1)],
                None,
                lambda x: onset,
                "cpu",
                groups_out=groups,
            )
        self.assertEqual(len(groups), 1)
        self.assertEqual([n[2] for n in groups[0].notes], [40, 47])


class HarmonyTest(unittest.TestCase):
    def choose(self, notes, strengths, chord="C"):
        state = LABELS.index(chord)
        ctx = Context(
            np.arange(16),
            4,
            0,
            0,
            SCALES[0],
            np.array([0]),
            np.array([state]),
            CHORDS[[state]] * 0.25,
        )
        keys = [pitch - 21 for pitch in notes]
        score = np.zeros(88)
        score[keys] = strengths
        return [k + 21 for k in harmonize(keys, score, 0, ctx)]

    def test_conflicting_thirds(self):
        self.assertEqual(
            self.choose([48, 51, 52, 55], [1, 0.58, 0.82, 0.95]), [48, 52, 55]
        )

    def test_chromatic_lead_and_incomplete_voicing(self):
        self.assertEqual(self.choose([61], [1]), [61])
        self.assertEqual(self.choose([48, 55], [1, 0.89]), [48, 55])

    def test_borrowed_chord_can_override_key(self):
        self.assertEqual(self.choose([53, 56, 60], [1, 0.9, 0.93], "Fm"), [53, 56, 60])

    def test_meter_follows_accent_and_pickup(self):
        ticks = np.arange(1, 65) * 0.5
        for count in (3, 4, 5):
            power = np.ones((700, 2))
            power[(ticks[1::count] * 20).astype(int)] = 10
            self.assertEqual(meter(ticks, np.zeros((700, 2, 12)), power), (count, 1))


class NoteComparisonTest(unittest.TestCase):
    def test_solo_is_independent_of_original_and_matches_comparison(self):
        source = np.cos(np.arange(44100) * 0.07)
        synth = np.sin(np.arange(32000) * 0.11)
        synth[:8000] = 0
        solo = output_audio(source, synth, compare=False)
        self.assertEqual(solo.shape, (32000, 1))
        self.assertFalse(solo[:8000].any())
        np.testing.assert_array_equal(solo, output_audio(-source, synth, compare=False))
        pair = output_audio(source, synth, compare=True)
        np.testing.assert_array_equal(pair[:, 1], solo[:, 0])
        self.assertTrue(pair[:8000, 0].any())

    def test_independent_strings_and_repeated_pitch(self):
        frame = np.zeros((100, 88))
        frame[:70, 60 - 21] = 1
        frame[20:50, 64 - 21] = 1
        frame[27:29, 60 - 21] = 0
        offset = np.zeros_like(frame)
        offset[15, 60 - 21] = 1
        attacks = [(0.0, 60, 1.0), (0.2, 64, 0.7), (0.4, 60, 0.5)]
        notes = releases(attacks, frame, offset)
        self.assertEqual([n[1] for n in notes], [0.4, 0.5, 0.7])

    def test_side_channel_survives_downmix(self):
        x = np.sin(np.arange(800) * 0.1)
        np.testing.assert_allclose(abs(mono(np.column_stack([x, -x]))), abs(x))

    def test_skipped_windows_do_not_invent_acoustic_audio(self):
        x = np.ones((2 * WINDOW, 2), dtype="f")
        a, e = split(x, lambda b: (0.3 * b, 0.7 * b), active=lambda i, j: i == 0)
        np.testing.assert_allclose(a + e, x, atol=1e-6)
        self.assertFalse(a[WINDOW:].any())
        self.assertTrue(a[0].all())
