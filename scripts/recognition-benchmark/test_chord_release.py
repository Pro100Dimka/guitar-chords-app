import unittest
import xml.etree.ElementTree as ET

import numpy as np
from chord_release import RATE, review, sustained
from tabs_preview import performances


class PreviewTest(unittest.TestCase):
    def test_shared_tempo_and_pickup(self):
        desc = '<score-part><midi-program>25</midi-program></score-part>'
        note = '<note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><string>1</string></note>'

        def part(tempo):
            return (
                '<part>'
                + ''.join(
                    '<measure>'
                    + (f'<sound tempo="{b}"/>' if tempo and b else '')
                    + note
                    + '</measure>'
                    for b in [90, None, 60, None]
                )
                + '</part>'
            )

        tree = ET.fromstring(
            '<score-partwise><part-list>'
            + desc * 2
            + '</part-list>'
            + part(True)
            + part(False)
            + '</score-partwise>'
        )
        first, second = performances(tree)
        self.assertEqual(first, second)
        self.assertAlmostEqual(second[-1][1], 2 * 60 / 90 + 2)

    def test_notes_and_silence(self):
        t = np.arange(RATE) / RATE
        tone = np.sin(2 * np.pi * 220 * t) + np.sin(2 * np.pi * 330 * t)
        self.assertTrue(sustained(tone, 0, 1, [57, 64]))
        self.assertFalse(sustained(tone, 0, 1, [51, 58]))
        tone[RATE // 3 :] = 0
        self.assertFalse(sustained(tone, 0, 1, [57, 64]))

    def test_dead_stroke_stops_sustain(self):
        def note(t, s):
            return {
                'start': t / 480,
                'end': t / 480 + 0.1,
                'string': s,
                'midi': 57 + s * 7,
                'arranged': True,
                'techniques': [],
                'tick': t,
                'ticks': 120,
            }

        v = {'tracks': [{'notes': [note(0, 0), note(0, 1), note(480, 0)], 'deadStrokes': [240]}]}
        self.assertEqual(review(v, 0, None), 0)
