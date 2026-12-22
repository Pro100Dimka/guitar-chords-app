import unittest
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from xml.etree import ElementTree as ET

import numpy as np
from picking_harmony import bridge
from recurring_layer import split_layers
from score import save
from score_xml import guitar_sound


class PickingHarmonyTests(unittest.TestCase):
    def test_split_exports_quieter_strumming_in_xml(self):
        bars = [
            {
                'tick': i * 1920,
                'ticks': 1920,
                'pickup': False,
                'bpm': 120,
                'beats': [2 * i + j / 2 for j in range(5)],
            }
            for i in range(3)
        ]
        notes = [
            {
                'tick': t,
                'ticks': 240,
                'start': t / 960,
                'end': t / 960 + 0.2,
                'string': s,
                'midi': m,
                'fret': 0,
                'techniques': [],
                'kind': 'single',
            }
            for t in (0, 1920, 2400, 2880, 3840, 4320, 4800)
            for s, m in ([(1, 64)] if not t else [(1, 64), (2, 59), (3, 55)])
        ]
        score = {
            'ppq': 480,
            'duration': 6,
            'clock': {'bars': bars, 'pulseTicks': 480, 'meter': [4, 4]},
            'tracks': [{'notes': notes, 'setup': {'capo': 0, 'tuning': [40, 45, 50, 55, 59, 64]}}],
        }
        regions = [(i, i, 0, [3, 3], 0 if i == 1 else 3, 2) for i in range(1, 4)]
        pattern = [(0, 64), (12, 64), (24, 64)]
        with patch('recurring_layer.inspect_layers', return_value=(48, pattern, regions)):
            self.assertTrue(split_layers(score, None, [], np.ones((600, 3))))
        with TemporaryDirectory() as folder:
            target = Path(folder) / 'Партитура.xml'
            save(score, target)
            self.assertEqual(list(target.parent.iterdir()), [target])
            parts = ET.parse(target).findall('part-list/score-part')
            self.assertEqual(
                [part.findtext('midi-instrument/volume') for part in parts], ['85', '55']
            )

    def test_mixer(self):
        part = ET.Element('score-part')
        guitar_sound(part, 'a', 1)
        guitar_sound(part, 'b', 2, 55)
        self.assertEqual([x.text for x in part.findall('.//volume')], ['85', '55'])

    def test_no_anchors(self):
        score = {'clock': {'pulseTicks': 480}, 'tracks': [{}, {}]}
        original = deepcopy(score)
        self.assertEqual(bridge(score, []), 0)
        self.assertEqual(score, original)
