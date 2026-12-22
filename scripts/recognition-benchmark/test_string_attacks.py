import unittest

import numpy as np
from chord_performance import check_plan
from string_attacks import picked_phrases, string_energy


def performance(groups):
    n = len(groups)
    time = 0.25 + np.arange(n) * 0.35
    wave = np.zeros(int((time[-1] + 0.5) * 16000))
    score = np.zeros((n, 88))
    rise = score.copy()
    onset = score.copy()
    for j, keys in enumerate(groups):
        k = round(time[j] * 16000)
        x = np.arange(4800) / 16000
        for p in keys:
            wave[k : k + len(x)] += np.sin(
                2 * np.pi * 440 * 2 ** ((p - 69) / 12) * x
            ) * np.exp(-7 * x)
            score[j, p - 21] = rise[j, p - 21] = onset[j, p - 21] = 0.9
    return {
        "waveform": wave,
        "time": time,
        "score": score,
        "onset": onset,
        "rise": rise,
        "delay": score * 0,
    }, {"bars": np.arange(n) // 4}


class StringTests(unittest.TestCase):
    def test_pairs_can_alternate_with_bass(self):
        layer, desc = performance([[45], [57, 64], [52], [59, 62]] * 4)
        self.assertTrue(picked_phrases(layer, desc)[1].all())
        check_plan(
            [[{"tick": 0}, {"tick": 480}, {"tick": 480}]], [{"ticks": 1920}], ["pick"]
        )
        with self.assertRaises(ValueError):
            check_plan([[{"tick": 0}, {"tick": 0}]], [{"ticks": 1920}], ["strum"])

    def test_changing_accent_is_not_a_pluck(self):
        layer, desc = performance([[45, 52, 57, 61, 64]] * 16)
        for j, key in enumerate([45, 64, 52, 61] * 4):
            layer["score"][j, key - 21] = 1.2
        self.assertFalse(picked_phrases(layer, desc)[1].any())

    def test_gain_independent(self):
        layer, _ = performance([[45], [57, 64], [52], [59, 62]] * 3)
        a = string_energy(layer)
        layer["waveform"] *= 0.03
        np.testing.assert_allclose(a, string_energy(layer), atol=1e-5)
