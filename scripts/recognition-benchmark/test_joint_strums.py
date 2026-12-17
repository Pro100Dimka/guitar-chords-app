import unittest

import numpy as np

from joint_strums import chord_classes, revise_grips
from score import validate


class JointStrumTests(unittest.TestCase):
    def setUp(self):
        self.frames = np.zeros((200, 177))
        self.frames[:, 0] = np.arange(200)/100
        self.gaps = np.zeros((200, 88))
        self.chords = np.zeros((200, 24))
        self.strokes = np.zeros((200, 3))
        self.tuning = [40, 45, 50, 55, 59, 64]
        self.notes = []
        # E major with two missing upper strings.
        for i, t in enumerate((.5, 1., 1.5)):
            j = round(t*100)
            self.chords[j, 4] = .8
            self.strokes[j, 0] = .85
            frets = [0, 2, 2, 1, 0, 0] if i != 1 else [0, 2, 2, 1, -1, -1]
            for s, f in enumerate(frets):
                if f >= 0:
                    self.notes.append(dict(start=t, end=t+.1, tick=i*480, ticks=120,
                                           string=6-s, fret=f, midi=self.tuning[s]+f,
                                           techniques=[]))
        for m in (59, 64):
            self.gaps[100, m-21] = .7
            self.frames[100, m+68] = .8
            self.frames[100:110, m-20] = .6

    def decode(self):
        track = dict(notes=self.notes, setup=dict(tuning=self.tuning, capo=0))
        revise_grips(track, self.frames, self.gaps, self.strokes, self.chords, 2.)
        validate(dict(clock=None, duration=2., tracks=[track]))
        self.assertEqual({n['tick'] for n in track['notes']}, {0, 480, 960})
        return sorted(n['midi'] for n in track['notes'] if n['tick'] == 480)

    def test_joint_recovery_and_partial_contact(self):
        self.assertEqual(self.decode(), [40, 47, 52, 56, 59, 64])
        self.frames[100, 59+68] = 0
        self.assertEqual(self.decode(), [40, 47, 52, 56, 64])
        self.strokes[100] = [0, 0, .9]
        self.assertEqual(self.decode(), [40, 47, 52, 56])

    def test_chord_alone_cannot_add_notes(self):
        self.gaps[:] = 0
        self.assertEqual(self.decode(), [40, 47, 52, 56])

    def test_extension_with_onset_is_kept(self):
        self.gaps[:] = 0
        self.notes.append(dict(start=1., end=1.1, tick=480, ticks=120, string=2,
                               fret=3, midi=62, techniques=[], phaseReset=True))
        self.assertIn(62, self.decode())
        self.notes[-1]['phaseReset'] = False
        self.assertNotIn(62, self.decode())

    def test_all_joint_labels(self):
        for root in range(12):
            self.assertEqual(chord_classes(root), {root, (root+4)%12, (root+7)%12})
            self.assertEqual(chord_classes(root+12), {root, (root+3)%12, (root+7)%12})
