import unittest
from unittest.mock import patch

import numpy as np

import guitar_types


class GuitarTypesTests(unittest.TestCase):
    @patch.object(guitar_types, 'WINDOW', 100)
    def test_direct_stereo_buses_survive_padding_and_overlaps(self):
        for length in (1, 99, 100, 101, 190, 191, 1001):
            with self.subTest(length=length):
                x = np.random.default_rng(length).normal(size=(length, 2)).astype('f')
                # Independent predictions. Neither should be reconstructed
                # as a fraction of the mixture or by subtraction.
                a, e = guitar_types.split(x, lambda part: (part[:, ::-1], -part))
                np.testing.assert_allclose(a, x[:, ::-1], atol=1e-6)
                np.testing.assert_allclose(e, -x, atol=1e-6)

    @patch.object(guitar_types, 'WINDOW', 100)
    def test_no_unprocessed_gap_at_a_change_of_instrument(self):
        x = np.zeros((900, 2), dtype='f')
        x[:410, 0] = 1
        x[410:, 1] = .1
        a, e = guitar_types.split(x, lambda part: (part * [0, 1], part * [1, 0]))
        np.testing.assert_allclose(a + e, x, atol=1e-6)
        self.assertTrue(np.all(a[:410] == 0))
        self.assertTrue(np.all(e[410:] == 0))
