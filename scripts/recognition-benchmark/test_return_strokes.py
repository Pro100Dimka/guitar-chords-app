import unittest

import numpy as np
from return_strokes import review_sweeps
from score import validate


class ReturnStrokeTests(unittest.TestCase):
    def decode(self, *, muted=False, confirmed=False, upper=False):
        notes = []
        for i, t in enumerate((0.2, 0.4, 0.6)):
            for s, m, f in [(6, 40, 0), (5, 47, 2), (4, 52, 2), (3, 56, 1)]:
                if s == 3 and i == 1:
                    continue
                notes.append(
                    {
                        'tick': i * 120,
                        'ticks': 120,
                        'start': t,
                        'end': t + 0.15,
                        'string': s,
                        'midi': m,
                        'fret': f,
                        'techniques': [],
                    }
                )
        track = {'notes': notes, 'setup': {'tuning': [40, 45, 50, 55, 59, 64], 'capo': 0}}
        frames = np.zeros((100, 177))
        frames[:, 0] = np.arange(100) / 100
        frames[40, 56 + 68] = 0.6
        frames[40:50, 56 - 20] = 0.7
        strokes = np.zeros((100, 3))
        strokes[40, 2 if muted else 1] = 0.8
        gaps = np.zeros((100, 88))
        gaps[40, 40 - 21] = 0.9 if confirmed else 0.3
        chords = np.zeros((100, 24))
        chords[40, 4] = 0.8
        hits = [[0.4, 40, 0.55]]
        if upper:
            hits.append([0.4, 56, 0.55])
        review_sweeps(track, {'pulseTicks': 480}, 1.0, frames, hits, strokes, gaps, chords)
        validate({'tracks': [track], 'duration': 1.0, 'clock': None})
        return {n['midi'] for n in track['notes'] if n['tick'] == 120}

    def test_weak_doubled_bass(self):
        self.assertEqual(self.decode(), {47, 52})
        self.assertEqual(self.decode(confirmed=True), {40, 47, 52})

    def test_treble_requires_contact(self):
        self.assertEqual(self.decode(upper=True, confirmed=True), {40, 47, 52, 56})
        self.assertEqual(self.decode(upper=True, muted=True), {40, 47, 52})
