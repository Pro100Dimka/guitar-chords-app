"""Offline checks of the optional HTDemucs adapter. No weights are needed."""

import importlib.util
import tempfile
import unittest
from pathlib import Path


class LinearSeparator:
    samplerate = 44100
    segment = 0.02
    sources = ("vocals", "guitar")

    def __call__(self, signal):
        import torch

        return torch.stack([0.25 * signal, 0.75 * signal], dim=1)


@unittest.skipUnless(importlib.util.find_spec("demucs"), "optional Demucs environment")
class WindowTests(unittest.TestCase):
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
