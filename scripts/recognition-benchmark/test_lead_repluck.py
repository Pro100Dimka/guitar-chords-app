import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
from lead_repluck import recover, restart
from melody_evidence import Tone


class RepluckTest(unittest.TestCase):
    def test_require_harmonics_and_new_energy(self):
        t = np.arange(32000) / 16000
        x = np.sin(2 * np.pi * 440 * t)
        y = x + 0.3 * np.sin(2 * np.pi * 880 * t)
        self.assertFalse(restart(y, 1, 69))
        self.assertFalse(restart(x * (t >= 1), 1, 69))
        for gain in (0.01, 1):
            self.assertTrue(restart(y * (t >= 1) * gain, 1, 69))

    def test_no_duplication_or_generated_beats(self):
        axis = np.arange(9) * 0.5
        frame = np.ones((400, 88))
        layer = {
            "time": axis,
            "continuous": frame * 0,
            "frame": frame,
            "offset": frame * 0,
            "waveform": np.zeros(64000),
        }
        for main_time, mode, expected in [
            (0.5, "pick", 3),
            (1.0, "pick", 2),
            (0.5, "strum", 2),
        ]:
            rows = [
                (SimpleNamespace(time=t, notes=[(t, t + 0.2, 64, 0.5)]), 0, 0)
                for t in (0.75, 1.25)
            ]
            with (
                patch(
                    "lead_repluck.scan",
                    return_value=[Tone(1.0, 64, 0, 0.8, 0.9, 0.8, 0)],
                ),
                patch("lead_repluck.restart", return_value=True),
            ):
                for _ in range(2):
                    recover(
                        rows,
                        [],
                        [(main_time, 1.2, 52, 0.6)],
                        [layer],
                        axis,
                        4,
                        [mode, "rest"],
                    )
            self.assertEqual(len(rows), expected)
            if expected == 3:
                self.assertEqual(rows[1][0].notes[0][1], 1.25)

    def test_layer_mask_alone_cannot_create_an_attack(self):
        from lead_repluck import bus_rise

        t = np.arange(32000) / 16000
        x = np.sin(2 * np.pi * 440 * t)
        stereo = np.column_stack((x, x))
        self.assertFalse(bus_rise(stereo, 1, 69))
        self.assertTrue(bus_rise(stereo * (t >= 1)[:, None], 1, 69))
        self.assertFalse(bus_rise(stereo, 0, 69))
