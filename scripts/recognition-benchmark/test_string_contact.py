import unittest
from copy import deepcopy

import numpy as np
from score import validate
from string_contact import contacts


class ContactTests(unittest.TestCase):
    def setUp(self):
        self.frames = np.zeros((200, 177))
        self.frames[:, 0] = np.arange(200) / 100
        self.frames[100, 64 + 68] = 0.8
        self.frames[100:110, 64 - 20] = 0.7
        self.gaps = np.zeros((200, 88))
        self.gaps[100, 64 - 21] = 0.4
        self.strokes = np.zeros((200, 3))
        self.strokes[100, 1] = 0.8
        self.chords = np.zeros((200, 24))
        self.chords[100, 4] = 0.8
        notes = []
        for i, t in enumerate((0.5, 1.0, 1.5)):
            for s, m, f in [(4, 52, 2), (3, 56, 1), (2, 59, 0), (1, 64, 0)]:
                if i == 1 and s == 1:
                    continue
                end = 1.3 if i == 0 and s == 1 else t + 0.2
                notes.append(
                    {
                        'start': t,
                        'end': end,
                        'midi': m,
                        'tick': 480 * i,
                        'ticks': 240,
                        'techniques': [],
                        'string': s,
                        'fret': f,
                    }
                )
        self.track = {'notes': notes, 'setup': {'tuning': [40, 45, 50, 55, 59, 64], 'capo': 0}}

    def review(self, predictions):
        contacts(
            self.track, self.frames, self.gaps, self.strokes, self.chords, 2.0, 480, predictions
        )
        validate({'tracks': [self.track], 'duration': 2.0, 'clock': None})
        return [(n['start'], n['end']) for n in self.track['notes'] if n['string'] == 1]

    def test_only_confirmed_repeat_ends_old_sustain(self):
        before = deepcopy(self.track)
        self.review([[1.2, 64, 1.3]])
        self.assertEqual(self.track, before)
        first, second, last = self.review([[1.0, 64, 1.1]])
        self.assertEqual(first, (0.5, 1.0))
        self.assertEqual(second[0], 1.0)
        self.assertEqual(last, (1.5, 1.7))

    def test_mute_and_sustain_without_attack(self):
        before = deepcopy(self.track)
        self.strokes[100, 2] = 0.95
        self.review([[1.0, 64, 1.2]])
        self.assertEqual(before, self.track)
        self.strokes[100, 2] = 0
        self.frames[100, 64 + 68] = 0
        self.review([[1.0, 64, 1.2]])
        self.assertEqual(before, self.track)

    def test_invalid_grip_restores_old_note(self):
        from unittest.mock import patch

        before = deepcopy(self.track)
        with patch('string_contact.apply_run', return_value=False) as attempt:
            self.review([[1.0, 64, 1.2]])
            attempt.assert_called_once()
        self.assertEqual(before, self.track)
