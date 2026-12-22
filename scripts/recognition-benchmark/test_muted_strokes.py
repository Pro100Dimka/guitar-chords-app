import unittest
import xml.etree.ElementTree as ET

import numpy as np
from muted_strokes import classify, features
from score_xml import write_note


class TestMuted(unittest.TestCase):
    def test_decay(self):
        typical = np.array([0, 1, 2, -20, 20, 20])
        m, d = classify(np.tile([0, 4, 7, -14, 20, 20], (8, 1)), typical)
        self.assertTrue(m)
        self.assertFalse(d.any())
        self.assertFalse(classify(np.tile(typical, (8, 1)), typical)[0])

    def test_audio(self):
        t = np.arange(4000) / 16000
        noise = np.random.default_rng(0).normal(size=len(t)) * np.exp(-60 * t)
        tone = np.sin(t * 2 * np.pi * 220)
        typical = np.array([0, 1, 2, -20, 15, 20])
        for x, expected in [(tone, False), (noise, True), (np.zeros_like(tone), False)]:
            z = features(x, [0])
            self.assertEqual(bool(classify(z, typical)[1][0]), expected, z)

    def test_marks(self):
        for technique in ('deadNote', 'palmMute', 'deadNote?', 'palmMute?'):
            m = ET.Element('measure')
            for j in range(2):
                n = {
                    'techniques': [technique],
                    'tick': 0,
                    'ticks': 480,
                    'midi': 40 + 5 * j,
                    'string': 6 - j,
                    'fret': 0,
                }
                write_note(m, 0, 480, '1/4', 1, n, chord=j > 0)
            self.assertEqual(len(m.findall('.//words')), int(technique == 'palmMute'))
            self.assertEqual(len(m.findall(".//notehead[.='x']")), 2 * int(technique == 'deadNote'))
