import unittest
from types import SimpleNamespace

import torch
from lead_inference import Normalization, Rotation


class Angles(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.calls = 0

    def get_seq_pos(self, length, *, device, dtype):
        return torch.arange(length, device=device, dtype=dtype)

    def forward(self, seq, *, seq_len, offset):
        self.calls += 1
        return torch.stack((seq, seq, seq * 0.3, seq * 0.3), -1)


class TestLeadInference(unittest.TestCase):
    def test_same_angles_for_keys_and_queries_and_new_lengths(self):
        angles = Angles()
        rotation = Rotation(angles)
        for length in (7, 7, 5):
            x = (
                torch.linspace(-1, 1, 8 * length)
                .reshape(1, length, 2, 4)
                .transpose(1, 2)
            )
            theta = torch.arange(length, dtype=x.dtype)[:, None] * torch.tensor(
                [1, 1, 0.3, 0.3]
            )
            left, right = x[..., 0::2], x[..., 1::2]
            cross = torch.stack((-right, left), -1).flatten(-2)
            want = x * theta.cos() + cross * theta.sin()
            torch.testing.assert_close(rotation.rotate_queries_or_keys(x), want)
        self.assertEqual(angles.calls, 2)

    def test_normalization_includes_silent_vectors(self):
        layer = SimpleNamespace(gamma=torch.linspace(-2, 2, 64))
        x = torch.linspace(-1, 1, 128).reshape(2, 64)
        x[0] = 0
        expected = torch.nn.functional.normalize(x, dim=-1) * 8 * layer.gamma
        torch.testing.assert_close(Normalization(layer)(x), expected)
