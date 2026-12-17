import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np
from mono_roles import RATE, count_parts


def plucks(frequency, step, offset):
    t = np.arange(18 * RATE, dtype=np.float32) / RATE
    return np.sin(2 * np.pi * frequency * t) * np.exp(-((t + offset) % step) * 2)


class RolesTest(unittest.TestCase):
    def test_independent_centered_parts(self):
        a, b = plucks(147, 0.53, 0), plucks(392, 0.71, 0.19)
        self.assertEqual(count_parts(a + b, b)[0], 2)
        self.assertEqual(count_parts(a + b, a)[0], 2)

    def test_echo_and_double(self):
        a = plucks(147, 0.53, 0)
        for b in (a, np.roll(a, RATE // 4), plucks(392, 0.53, 0.21)):
            self.assertEqual(count_parts(a + b, b)[0], 1)

    def test_short_silent_and_unaligned(self):
        x = np.zeros(RATE * 15, dtype=np.float32)
        self.assertEqual(count_parts(x, x), (1, []))
        self.assertEqual(count_parts(x[:10], x[:10]), (1, []))
        with self.assertRaises(ValueError):
            count_parts(x, x[1:])

    def test_compact_routing(self):
        import separate

        for mode in ('default', 'single', 'stereo', 'confirmed'):
            with self.subTest(mode=mode), TemporaryDirectory() as tmp:
                ready, result = Path(tmp) / 'tracks', Path(tmp) / 'result'
                ready.mkdir()
                pair = ['Гитара 1.wav', 'Гитара 2.wav']
                single = ['Гитары.wav']
                for name in ['Бас.wav'] + (pair if mode == 'stereo' else single):
                    (ready / name).touch()

                def worker(cmd, check, mode=mode, pair=pair):
                    if mode == 'confirmed':
                        cmd[-1].mkdir()
                        for name in pair:
                            (cmd[-1] / name).touch()

                with patch.object(separate.subprocess, 'run', side_effect=worker) as run:
                    separate.compact_tracks(ready, result, None if mode == 'default' else 'weights')
                    self.assertEqual(run.called, mode in ('single', 'confirmed'))
                expected = pair if mode in ('stereo', 'confirmed') else single
                self.assertCountEqual([f.name for f in result.iterdir()], ['Бас.wav'] + expected)
