import unittest
from unittest.mock import patch

import numpy as np
from lead_sustain import continuous, merge_sustains


def signal(m, effect):
    f = 440 * 2 ** ((m - 69) / 12)
    t = np.arange(16000) / 16000
    u = t - 0.5
    phase = 2 * np.pi * f * t
    if effect == 'vibrato':
        phase += 0.65 * np.sin(2 * np.pi * 5 * t)
    if effect == 'wide':
        # Five cycles per second, roughly half a semitone in each direction.
        phase += f * (2 ** (0.5 / 12) - 1) / 5 * np.sin(2 * np.pi * 5 * t)
    if effect == 'repick':
        phase += 1.9 * (u >= 0)
    x = np.sin(phase) + 0.3 * np.sin(2 * phase)
    if effect == 'wah':
        x += 0.65 * np.cos(2 * np.pi * 2 * t) ** 2 * np.sin(3 * phase) + 0.7 * np.sin(
            2 * np.pi * 2 * t
        ) ** 2 * np.sin(5 * phase)
    if effect == 'gain':
        x *= 0.8 + 0.16 * np.sin(2 * np.pi * 5 * t)
    if effect == 'mute':
        x[abs(u) < 0.025] = 0
    if effect == 'attack':
        x += np.random.default_rng(5).normal(size=len(x)) * np.exp(-abs(u) * 300)
    if effect == 'drive':
        x = np.tanh(3 * x)
    return x


class TestSustain(unittest.TestCase):
    def test_modulation_and_new_attacks(self):
        for m in (45, 55, 67, 71, 81):
            for effect in ('wah', 'gain', 'drive', 'vibrato', 'mute', 'repick', 'attack'):
                x = signal(m, effect)
                self.assertEqual(
                    continuous(x, x, m, 0.5),
                    effect in ('wah', 'gain', 'drive', 'vibrato'),
                    (m, effect),
                )

    def test_merge_only_adjacent_same_string_and_preserve_duration(self):
        x = signal(67, 'vibrato')
        for mode in ('join', 'vote', 'chord', 'technique', 'gap', 'string', 'mix'):
            gaps = np.zeros((100, 88))
            notes = [
                {
                    'midi': 67,
                    'string': 2,
                    'start': t,
                    'end': t + 0.25,
                    'kind': 'single',
                    'techniques': [],
                    'tick': i * 240,
                    'ticks': 240,
                    'ridgeEnd': 0.75,
                }
                for i, t in enumerate((0.25, 0.5))
            ]
            if mode == 'vote':
                gaps[50, 46] = 0.35
            if mode == 'chord':
                notes[1]['kind'] = 'simultaneous'
            if mode == 'technique':
                notes[1]['techniques'] = ['slide?']
            if mode == 'gap':
                notes[0]['ticks'] = 120
            if mode == 'string':
                notes[1]['string'] = 1
            tr = {'notes': notes}
            with patch('lead_sustain.written_bars', return_value=[]):
                result = merge_sustains(
                    tr, [], x, signal(67, 'repick') if mode == 'mix' else x, [(0.5, 67, 0.75)], gaps
                )
            self.assertEqual(bool(result), mode == 'join', mode)
            if result:
                self.assertEqual(len(tr['notes']), 1)
                self.assertEqual(notes[0]['ticks'], 480)
                self.assertEqual(notes[0]['physicalSeconds'], 0.5)

    def test_vibrato_with_weak_model_vote_and_an_intervening_note(self):
        for mode in ('smooth', 'repick', 'strong', 'occupied', 'covered', 'unison'):
            x = signal(67, 'wide' if mode != 'repick' else 'repick')
            gaps = np.zeros((100, 88))
            gaps[50, 46] = 0.8 if mode == 'strong' else 0.27
            first = {
                'midi': 67,
                'string': 2,
                'start': 0.25,
                'end': 0.5,
                'kind': 'single',
                'techniques': [],
                'tick': 0,
                'ticks': 240,
                'ridgeEnd': 0.75,
            }
            second = dict(first, start=0.5, end=0.75, tick=240)
            middle = dict(
                first,
                start=0.38,
                end=0.45,
                tick=120,
                ticks=120,
                string=2 if mode == 'occupied' else 4,
                midi=50,
            )
            if mode in ('covered', 'unison'):
                second.update(string=1)
                first.update(end=0.75, ticks=480 if mode == 'covered' else 240)
            tr = {'notes': [first, middle, second]}
            with patch('lead_sustain.written_bars', return_value=[]):
                removed = merge_sustains(tr, [], x, x, [(0.5, 67, 0.75)], gaps)
            self.assertEqual(bool(removed), mode in ('smooth', 'covered'), mode)
            self.assertIn(middle, tr['notes'])
