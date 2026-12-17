import unittest
from unittest.mock import patch

import numpy as np
from fretboard import STANDARD
from picking_run import correct_octaves, realize, stabilize


class PickingTests(unittest.TestCase):
    def test_octave_needs_two_votes_and_no_upper_attack(self):
        for pitch in (50, 55, 61):
            for mode in ('match', 'upper', 'unconfirmed', 'held_out', 'chord'):
                notes = [
                    {
                        'start': t,
                        'end': t + 0.35,
                        'techniques': [],
                        'tick': i * 240,
                        'ticks': 240,
                        'kind': 'arpeggio',
                        'midi': m,
                        'string': s,
                        'fret': 0,
                    }
                    for i, (t, m, s) in enumerate(
                        [(0.0, pitch, 3), (0.25, pitch + 12, 1), (0.75, pitch, 3)]
                    )
                ]
                probs = np.zeros((120, 88))
                probs[25, pitch - 21] = 0.9
                pred = [(0.25, pitch, 0.6)]
                if mode == 'upper':
                    pred.append((0.25, pitch + 12, 0.45))
                if mode == 'unconfirmed':
                    probs.fill(0)
                if mode == 'held_out':
                    notes[0]['end'] = 0.2
                if mode == 'chord':
                    notes[1]['kind'] = 'simultaneous'
                with patch('picking_run.written_bars', return_value=[]):
                    result = correct_octaves({'notes': notes}, pred, probs, [])
                self.assertEqual(bool(result), mode == 'match')
                if result:
                    self.assertEqual(notes[1]['midi'], pitch)
                    self.assertEqual(notes[0]['end'], notes[1]['start'])
                    self.assertEqual(notes[1]['tick'], 240)

    def test_cross_bar_position(self):
        self.check_run([])

    def test_muted_note_does_not_freeze_the_whole_run(self):
        self.check_run(['palmMute?'])

    def check_run(self, techniques):
        notes = [
            {
                'start': i * 0.2,
                'end': i * 0.2 + 0.15,
                'techniques': [],
                'tick': i * 240,
                'ticks': 240,
                'kind': 'arpeggio',
                'midi': STANDARD[6 - s] + f,
                'string': s,
                'fret': f,
            }
            for i, (s, f) in enumerate(
                [(5, 3), (4, 2), (3, 0), (2, 1)] * 3 + [(6, 8), (5, 7), (4, 5), (3, 5)] * 3
            )
        ]
        notes[0]['techniques'] = techniques
        expected = [n['midi'] for n in notes]
        stabilize({'notes': notes, 'setup': {'tuning': STANDARD, 'capo': 0}}, [0, 2880])
        if techniques:
            self.assertEqual((notes[0]['string'], notes[0]['fret']), (5, 3))
        frets = [n['fret'] for n in notes if n['fret']]
        self.assertLessEqual(max(frets) - min(frets), 3)
        self.assertEqual([STANDARD[6 - n['string']] + n['fret'] for n in notes], expected)
        self.assertTrue(realize(notes))
