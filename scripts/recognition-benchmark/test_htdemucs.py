"""Offline checks of the optional HTDemucs adapter. No weights are needed."""

import importlib.util
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


class LinearSeparator:
    samplerate = 44100
    segment = 0.02
    sources = ("vocals", "guitar")

    def __call__(self, signal):
        import torch

        return torch.stack([0.25 * signal, 0.75 * signal], dim=1)


@unittest.skipUnless(importlib.util.find_spec("demucs"), "optional Demucs environment")
class WindowTests(unittest.TestCase):
    def test_low_memory_overlap_matches_complete_buffers(self):
        import torch
        from run_htdemucs import predict, stream_predictions

        class Ramp(LinearSeparator):
            def __call__(self, x):
                # Adjacent windows give different estimates in the overlap.
                local = x * torch.linspace(0.1, 0.9, x.shape[-1])
                return torch.stack([local, x - local], dim=1)

        for length in (1, 29, 881, 882, 883, 1254, 1654, 4015, 10621):
            with self.subTest(length=length):
                x = torch.linspace(-0.4, 0.8, length * 2).reshape(2, length)
                expected = predict(Ramp(), x)
                chunks = list(stream_predictions(Ramp(), x))
                y = torch.cat(chunks, dim=-1)
                self.assertEqual(tuple(y.shape), (2, 2, length))
                torch.testing.assert_close(y[0], expected["instrumental"])
                torch.testing.assert_close(y[1], expected["guitar"])

    def test_low_memory_gain_clock_and_wall_time_use_the_full_recording(self):
        import numpy as np
        import torch
        from run_htdemucs import FFMPEG, STEREO, run_low_memory

        class Loud(LinearSeparator):
            def __call__(self, x):
                return torch.stack([-x, 3 * x], dim=1)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "case.pcm"
            samples = np.arange(16001)
            amplitude = np.where(samples < 8000, 4000, 24000)
            signal = (amplitude * np.sin(samples * 0.11)).astype("<i2")
            signal.tofile(source)
            report = run_low_memory(Loud(), source, root, mp3=True)
            self.assertGreater(report["process_peak_mib"], 0)
            self.assertGreater(report["windows"], 1)
            self.assertGreater(report["separation_and_spool_elapsed"], 0)
            self.assertGreater(report["elapsed"], report["separation_and_spool_elapsed"])
            self.assertAlmostEqual(
                report["real_time_factor"], report["elapsed"] / report["seconds"]
            )
            self.assertAlmostEqual(
                report["audio_seconds_per_wall_second"] * report["real_time_factor"], 1
            )
            for label in ("instrumental", "guitar"):
                self.assertLess(report[label + "_gain"], 1)
                pcm = np.fromfile(root / f"case-{label}.pcm", dtype="<i2")
                self.assertEqual(len(pcm), len(signal))
                self.assertEqual(len(pcm), report[label + "_pcm_frames"])
                # The late peak must govern gain in the quieter first half too.
                self.assertAlmostEqual(
                    np.std(pcm[100:7800]) / np.std(pcm[8200:15900]), 1 / 6, places=2
                )
                encoded = root / f"case-{label}.mp3"
                decoded = subprocess.check_output(
                    FFMPEG + ["-i", str(encoded)] + STEREO + ["-"]
                )
                self.assertEqual(len(decoded), 8 * report["input_stereo_frames"])
            self.assertFalse(list(root.rglob("*.f32")))

    def test_low_memory_is_opt_in_and_does_not_force_training_context(self):
        import run_htdemucs as adapter

        with tempfile.TemporaryDirectory() as tmp:
            for low_memory in (False, True):
                model = LinearSeparator()
                out = str(Path(tmp) / str(low_memory))
                args = ["separator", "checkpoint", out, "song.wav", "--threads", "1"]
                if low_memory:
                    args.append("--low-memory")
                with (
                    patch("sys.argv", args),
                    patch.object(adapter, "load", return_value=model),
                    patch.object(adapter, "run") as reference,
                    patch.object(adapter, "run_low_memory") as streaming,
                    patch.object(adapter.torch, "set_num_threads"),
                    patch.object(adapter.torch, "set_num_interop_threads"),
                ):
                    adapter.main()
                self.assertEqual(reference.called, not low_memory)
                self.assertEqual(streaming.called, low_memory)
                if low_memory:
                    self.assertFalse(model.use_train_segment)
                    self.assertEqual(model.segment, 3.8)
                else:
                    self.assertEqual(model.segment, LinearSeparator.segment)

    def test_overlap_sums_and_centered_padding(self):
        import torch
        from run_htdemucs import predict

        # Cover both sides of the 882-sample test window and several strides.
        for length in (1, 29, 881, 882, 883, 900, 1254, 1826, 4015):
            with self.subTest(length=length):
                x = torch.linspace(-0.4, 0.8, length * 2).reshape(2, length)
                out = predict(LinearSeparator(), x)
                centered = x - x.mean()
                torch.testing.assert_close(out["guitar"], centered * 0.75)
                torch.testing.assert_close(out["instrumental"], x - centered * 0.25)

    def test_bad_checkpoint_and_exact_pcm_roundtrip_length(self):
        from run_htdemucs import load, run

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "test.pcm"
            source.write_bytes(b"\x90\x34\x94\x15" * 8000 + b"\x00\x00")
            with self.assertRaisesRegex(ValueError, "checkpoint"):
                load(source)
            run(LinearSeparator(), source, root, mp3=False)
            for role in ("guitar", "instrumental"):
                target = root / f"test-{role}.pcm"
                self.assertEqual(target.stat().st_size, source.stat().st_size)


if __name__ == "__main__":
    unittest.main()
