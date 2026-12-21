import unittest

import numpy as np
from lead_register import resolve
from playable_preview import Attack


class RegisterTests(unittest.TestCase):
    def test_pitch_evidence_overrides_isolated_subharmonic_only(self):
        for low in (36, 43, 52):
            high = low + 12
            t = np.arange(32000) / 16000
            wave = np.sin(2 * np.pi * 440 * 2 ** ((high - 69) / 12) * t)
            for genuine, blocked in ((True, False), (False, True), (False, False)):
                audio = wave.copy()
                if genuine:
                    audio += np.sin(2 * np.pi * 440 * 2 ** ((low - 69) / 12) * t)
                frame = np.zeros((200, 88))
                frame[:, high - 21] = 0.9
                onset = frame.copy()
                layer = {"waveform": audio, "frame": frame, "continuous": onset}
                rows = [
                    (
                        Attack(a, np.zeros(88), onset, frame, [(a, a + 0.18, p, 0.6)]),
                        0,
                        0,
                    )
                    for a, p in ((0.75, high), (1.0, low), (1.25, high))
                ]
                resolve(rows, [layer, layer], [(1.0, 1.2, high)] if blocked else [])
                self.assertEqual(
                    rows[1][0].notes,
                    [(1.0, 1.18, low if genuine or blocked else high, 0.6)],
                )

    def test_no_automatic_octave_shift(self):
        row = Attack(0.5, np.zeros(88), None, None, [(0.5, 0.9, 38, 0.7)])
        resolve([(row, 0, 0)], [{}])
        self.assertEqual(row.notes[0][2], 38)

    def test_missing_fundamental_and_tempo(self):
        for low in (38, 46, 57):
            for beat in (0.28, 0.8):
                t = np.arange(48000) / 16000
                phase = 2 * np.pi * 440 * 2 ** ((low - 69) / 12) * t
                high = low + 12
                frame = np.zeros((300, 88))
                frame[:, high - 21] = 0.9
                for partials, expected in [
                    ([2, 4, 6, 8], high),
                    ([2, 3, 4, 5, 6], low),
                ]:
                    for gain in (1, 0.01):
                        wave = sum(np.sin(n * phase) for n in partials) * gain
                        layer = {"waveform": wave, "frame": frame, "continuous": frame}
                        rows = [
                            (
                                Attack(
                                    a,
                                    np.zeros(88),
                                    frame,
                                    frame,
                                    [(a, a + 0.13, p, 0.7)],
                                ),
                                0,
                                0,
                            )
                            for a, p in (
                                (1.3 - beat, high),
                                (1.3, low),
                                (1.3 + beat, high),
                            )
                        ]
                        resolve(rows, [layer], axis=np.arange(15) * beat)
                        self.assertEqual(rows[1][0].notes[0][2], expected)
