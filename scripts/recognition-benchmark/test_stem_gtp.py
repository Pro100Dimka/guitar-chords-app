import unittest

import numpy as np

from fretboard import solve
from stem_gtp import adapt_stem


class StemTests(unittest.TestCase):
    def setUp(self):
        self.frames = np.zeros((200, 177))
        self.frames[:, 0] = np.arange(200)/100
        self.strokes = np.zeros((200, 3))
        self.gaps = np.zeros((200, 88))
        self.events, self.pred = [], []
        for j in (20, 50, 80, 110, 140):
            self.strokes[j, 0] = .9
            for m in (45, 50):
                self.events.append(dict(start=j/100, midi=m, strength=.65, rise=.3,
                                        gain=2., onset=.75, frame=j, level=.6))
                self.pred.append([j/100, m, j/100+.2])
                self.gaps[j, m-21] = .8
        self.pred.append([.8, 55, 1.])
        self.gaps[80, 34] = .8
        self.frames[80, 123] = .65
        self.frames[80:87, 35] = .4

    def decode(self):
        return adapt_stem(self.events, self.frames, self.strokes, self.gaps, self.pred)

    def test_missing_string(self):
        extra = [n for n in self.decode() if n.get("recovered")]
        self.assertEqual([(n["start"], n["midi"]) for n in extra], [(.8, 55)])
        self.assertFalse(any("pitchSupport" in n for n in self.events))

    def test_ringing_or_click_alone(self):
        self.frames[80, 123] = 0
        self.assertEqual(len(self.decode()), 10)
        self.frames[80, 123] = .65
        self.frames[81:, 35] = 0
        self.assertEqual(len(self.decode()), 10)

    def test_no_consensus(self):
        self.pred = self.pred[-1:]
        self.assertEqual(self.decode(), self.events)
        self.pred.clear()
        self.assertIs(self.decode(), self.events)

    def test_fast_roll(self):
        self.events.append(dict(self.events[0], start=.88, frame=88))
        self.assertEqual(len(self.decode()), len(self.events))

    def test_quiet_octave_keeps_separate_string(self):
        setup = dict(tuning=[40, 45, 50, 55, 59, 64], capo=0)
        low = dict(self.events[0], midi=40, level=.95)
        high = dict(self.events[1], midi=52, level=.35, strength=.59)
        self.assertEqual(len(solve([low, high], self.frames, setup)), 1)
        notes = solve([low, dict(high, pitchSupport=True)], self.frames, setup)
        self.assertEqual(len({n["string"] for n in notes}), 2)
