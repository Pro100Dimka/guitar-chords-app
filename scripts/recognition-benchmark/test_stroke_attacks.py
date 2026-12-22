import unittest
import xml.etree.ElementTree as ET

import numpy as np
from fretboard import RATE
from score_xml import write_voice
from stroke_attacks import percussion, recover_muted


class TestAttacks(unittest.TestCase):
    def test_purely_percussive(self):
        rng = np.random.default_rng(37)
        for bpm in (83, 132, 171):
            sec = 60 / bpm
            bars = [
                {'tick': j * 1440, 'ticks': 1440, 'beats': [(3 * j + h) * sec for h in range(4)]}
                for j in range(5)
            ]
            x = np.zeros(round(15 * sec * RATE))
            for b in bars:
                offset = round(b['beats'][1] * RATE)
                x[offset : offset + 400] += rng.normal(size=400) * np.hanning(400)
            zeros = np.zeros_like(x)
            self.assertEqual(
                percussion(bars, 480, x, zeros, []), [(j, 1440 * j + 480) for j in range(5)]
            )
            self.assertFalse(percussion(bars, 480, x, x, []))
            self.assertFalse(percussion(bars, 480, zeros, zeros, []))
            self.assertFalse(
                percussion(bars, 480, x, zeros, [{'tick': 1440 * j + 480} for j in range(5)])
            )

    def test_xml_unpitched(self):
        m = ET.Element('measure')
        write_voice(
            m,
            {'tick': 0, 'ticks': 1920},
            [{'tick': 480, 'ticks': 120, 'techniques': ['deadNote']}],
            2,
        )
        self.assertEqual(len(m.findall('.//unpitched')), 1)
        self.assertEqual(m.findtext('.//notehead'), 'x')
        self.assertIsNone(m.find('.//pitch'))
        self.assertEqual(sum(int(n.text) for n in m.iter('duration')), 1920)

    def test_no_invention_in_silence(self):
        def run(signal, change):
            notes = [
                {
                    'tick': t,
                    'ticks': 240,
                    'start': t / 960,
                    'end': t / 960 + 0.2,
                    'techniques': ['palmMute'],
                    'rhythmGrip': (int(change and t == 480),),
                    'string': s,
                    'midi': 50 - s,
                }
                for t in [0, 480]
                for s in [5, 6]
            ]
            r = []
            recover_muted(
                {'notes': notes}, [{'tick': 0, 'ticks': 960, 'beats': [0, 0.5, 1]}], 480, signal, r
            )
            return r

        x = np.zeros(RATE)
        self.assertFalse(run(x, False))
        x[RATE // 4 : RATE // 4 + 800] = np.sin(np.arange(800) * 2 * np.pi * 105 / RATE)
        self.assertFalse(run(x, True))
        self.assertEqual(run(x, False), [(1, 240, 'palmMute')])
