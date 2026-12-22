import unittest
import xml.etree.ElementTree as ET

import numpy as np
from chord_register import consensus, inaudible
from fretboard import RATE
from tabs_preview import performances


class TestRegister(unittest.TestCase):
    def test_quiet(self):
        signal = np.zeros(RATE * 3, dtype=np.float32)
        signal[:RATE] = np.sin(np.arange(RATE) * 0.1)
        signal[RATE : RATE * 2] = signal[:RATE] * 0.015
        gs = [[{'start': t}] for t in [0.5, 1.5, 2.5]]
        self.assertEqual(inaudible(signal, gs), {2})
        self.assertFalse(inaudible(signal * 0, gs))

    def test_sparse_and_transposed(self):
        for pitch in [38, 40, 45, 49]:
            grip = [
                {'midi': pitch + offset, 'string': s, 'fret': f, 'techniques': []}
                for offset, s, f in [(0, 6, 0), (7, 5, 2), (12, 4, 2)]
            ]
            self.assertIsNone(consensus([[n] for n in grip] * 4))
            self.assertEqual(len(consensus([grip[:2]] * 4 + [grip])), 2)

    def test_ties_and_tempo(self):
        x = ET.fromstring(
            """<score-partwise><part-list><score-part><midi-program>25</midi-program></score-part></part-list><part><measure><attributes><divisions>2</divisions></attributes><direction><sound tempo="60"/></direction><note><pitch><step>E</step><octave>2</octave></pitch><duration>2</duration><tie type="start"/><string>6</string></note></measure><measure><direction><sound tempo="120"/></direction><note><pitch><step>E</step><octave>2</octave></pitch><duration>2</duration><tie type="stop"/><string>6</string></note></measure></part></score-partwise>"""
        )
        self.assertEqual(list(performances(x)), [[[0, 1.5, 0, 40, False]]])
