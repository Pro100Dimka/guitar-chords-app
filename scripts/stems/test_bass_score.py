import unittest
from xml.etree import ElementTree as ET

import numpy as np
from bass_score import _gap_pitch, arrange, bass_activity, detect
from mobile_score import tablature
from score_xml import write_bass


class BassTest(unittest.TestCase):
    def test_residue_and_brief_quiet_solo_at_different_mix_levels(self):
        for rate, stereo in ((16000, False), (44100, True)):
            t = np.arange(8*rate)/rate
            tone = np.sin(2*np.pi*110*t)
            if stereo:
                tone = np.column_stack([tone, .7*tone])
            for gain in (.001, .4):
                mix = gain*tone
                leak = .002*mix
                for second in (1, 4, 7):
                    leak[second*rate:second*rate+rate//3] *= 10
                self.assertFalse(bass_activity(mix, leak, rate))
                leak[2*rate:4*rate] = .02*mix[2*rate:4*rate]
                self.assertTrue(bass_activity(mix, leak, rate))

    def test_detuned_line_with_pitch_drift_at_attack(self):
        keys = [33, 36, 38, 40, 43]
        for offset in (-.36, 0., .36):
            line = []
            for key in keys:
                pitch = key+offset+np.where(np.arange(6400)<1600, np.sign(offset)*.23, 0)
                phase = np.cumsum(2*np.pi*440*2**((pitch-69)/12)/16000)
                line.append(np.r_[np.sin(phase), np.zeros(1600)])
            self.assertEqual([n["midi"] for n in detect(np.concatenate(line))], keys)

    def test_octave_requires_loss_of_lower_partials(self):
        t = np.arange(19200)/16000
        phase = 2*np.pi*55*t
        for residual, expected in ((.12, 33), (0, 45)):
            gain = np.where((t >= .4) & (t < .8), residual, .65)
            audio = gain*(np.sin(phase)+np.sin(3*phase))+np.sin(2*phase)
            notes = detect(audio)
            self.assertEqual([n["midi"] for n in notes if n["start"] <= .6 < n["end"]],
                             [expected])

    def test_gap_needs_harmonic_evidence(self):
        for key in (38, 46, 55):
            phase = 2*np.pi*440*2**((key-69)/12)*np.arange(2400)/16000
            self.assertEqual(_gap_pitch(.55*np.sin(phase)+np.sin(2*phase)), key)
            self.assertIsNone(_gap_pitch(np.sin(phase)))
            self.assertIsNone(_gap_pitch(np.sin(phase)+np.sin(1.5*phase)))

    def test_vibrato_does_not_repeat_a_sustained_note(self):
        t = np.arange(32000)/16000
        audio = np.sin(2*np.pi*55*t+.15*np.sin(2*np.pi*5*t))
        self.assertEqual([n["midi"] for n in detect(audio)], [33])

    def test_repeated_attacks_without_fundamental_level_change(self):
        for period in (.25, .38):
            samples = round(period*16000)
            t = np.arange(5*samples)/16000
            phase = 2*np.pi*55*t
            tone = .25*np.sin(phase)+.12*np.sin(2*phase)
            attack = .06*np.sin(9*phase)*np.exp(-35*(np.arange(len(t)) % samples)/16000)
            for gain in (1, .001):
                line = detect(gain*(tone+attack))
                self.assertEqual([n["midi"] for n in line], [33]*5)
                np.testing.assert_allclose([n["start"] for n in line], np.arange(5)*period, atol=.04)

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
