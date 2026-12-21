import unittest
from xml.etree import ElementTree as ET

import numpy as np

from bass_score import arrange, detect
from mobile_score import tablature
from score_xml import write_bass


class BassTest(unittest.TestCase):
    def test_silence_and_noise(self):
        for audio in (None, np.zeros(32000), np.random.default_rng(2).normal(0, .03, 32000)):
            self.assertFalse(detect(audio))

    def test_pitches_and_repeated_attacks(self):
        t = np.arange(6400)/16000
        keys = [28, 28, 33, 38, 43, 52, 62]
        line = []
        for key in keys:
            phase = 2*np.pi*t*440*2**((key-69)/12)
            line.extend([(.4*np.sin(phase)+.2*np.sin(2*phase))*np.exp(-2*t), np.zeros(2000)])
        self.assertEqual([n["midi"] for n in detect(np.concatenate(line))], keys)

    def test_four_strings_drop_tuning_and_ties(self):
        clock = dict(meter=[4,4], bpm=120, bars=[
            dict(tick=i*1920, ticks=1920, beats=list(i*2+np.arange(5)/2), pickup=False)
            for i in range(2)])
        part = arrange([dict(midi=26, start=1.5, end=2.5, velocity=80)], clock)
        root = ET.Element("score-partwise")
        write_bass(root, ET.SubElement(root, "part-list"), clock, part, True)
        self.assertEqual(root.findtext(".//staff-lines"), "4")
        self.assertEqual(root.findtext(".//technical/string"), "4")
        self.assertEqual([n.get("type") for n in root.iter("tie")], ["start","stop"])
        track = dict(setup=dict(tuning=[40,45,50,55,59,64], capo=0), notes=[
            dict(string=1, fret=0, tick=0, ticks=480, start=0, end=.5, kind="single", techniques=[])
        ], bars=[])
        tab = tablature(dict(clock=clock, tracks=[track], bass=part))["tracks"][0]
        self.assertEqual(tab["instrument"], "bass")
        self.assertEqual(tab["tuning"], [26,33,38,43])
        self.assertEqual(tab["notes"][0]["string"], 0)
