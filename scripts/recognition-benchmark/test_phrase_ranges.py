import unittest
from fractions import Fraction
from io import BytesIO

import numpy as np
from compare_guitar_xml import compare, group, read
from phrase_ranges import pick, recurring, review


class PhraseRanges(unittest.TestCase):
    def test_tuning_and_unisons(self):
        notes, diff = read(
            BytesIO(
                b"""<score-partwise><part><measure><attributes><divisions>2</divisions><staff-details><staff-tuning line="1"><tuning-step>D</tuning-step><tuning-octave>2</tuning-octave></staff-tuning></staff-details></attributes><note><rest/><duration>1</duration></note><note><pitch><step>E</step><octave>2</octave></pitch><duration>2</duration><notations><technical><string>1</string><fret>0</fret></technical></notations></note></measure></part></score-partwise>"""
            )
        )
        self.assertEqual(diff, {2: 1})
        self.assertEqual(notes, [(1, Fraction(1, 2), 40, 38)])
        self.assertEqual(compare(group(notes * 2, {}, True), group(notes, {}, True))['missing'], 1)
        self.assertEqual(compare(group(notes, {}), group(notes, {}, True))['matches'], 0)

    def test_transposed_grip(self):
        for capo in (0, 2, 4):
            setup = {'tuning': [40, 45, 50, 55, 59, 64], 'capo': capo}
            g = [{'midi': m + capo, 'rhythmGrip': [0, 2, 2, 0, 0, 0]} for m in (40, 47, 52, 55)]
            self.assertEqual(
                [m for s, f, m in pick(g, [g] * 5, setup, True, True)], [40 + capo, 47 + capo]
            )
            self.assertEqual(len(pick(g, [g] * 5, setup, False, True)), 3)
            self.assertEqual(len(pick(g, [g] * 5, setup, False, False)), 4)

    def test_no_reference_or_repair_in_silence(self):
        data = {'clock': {'bars': [], 'pulseTicks': 480}, 'tracks': [{'notes': []}]}
        self.assertEqual(review(data, 0, np.zeros(16000)), (0, 0))

    def test_recurring_grip_requires_consensus(self):
        bars = [{'tick': 1440 * i, 'ticks': 1440} for i in range(3)]
        gs = [
            [
                {'tick': i * 240, 'techniques': [], 'midi': 40 + s, 'string': 6 - s, 'fret': 0}
                for s in range(2 if i == 2 else 3)
            ]
            for i in range(18)
        ]
        self.assertIn(2, recurring(gs, bars))
        gs[8][0]['techniques'] = ['palmMute']
        self.assertNotIn(2, recurring(gs, bars))
