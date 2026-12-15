import unittest

import numpy as np

from fast_graph import parity_basis


class FourierParityTest(unittest.TestCase):
    def test_reconstructs_both_channels_including_dc_and_nyquist(self):
        rng = np.random.default_rng(231)
        samples = rng.standard_normal((2, 2048, 3), dtype=np.float32)
        for odd in (False, True):
            low = rng.standard_normal((1025, 2048), dtype=np.float32)
            signs = np.tile([1, -1] if odd else [-1, 1], 1024).astype("f")
            low[-1, signs < 0] = 0
            weights = np.concatenate((low, low[-2::-1] * signs))
            pairs = np.stack((samples[:, ::2], samples[:, 1::2]), axis=1)
            parts = parity_basis(weights, odd) @ pairs
            a, b = parts[:, 0], parts[:, 1]
            upper = (a - b if odd else b - a)[:, -2::-1]
            actual = np.concatenate((a + b, upper), axis=1)
            np.testing.assert_allclose(actual, weights @ samples, atol=2e-4, rtol=1e-5)
            weights[0, 1] += 1
            with self.assertRaises(ValueError):
                parity_basis(weights, odd)
