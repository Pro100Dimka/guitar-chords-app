"""Synthetic isolated voices, without running the guitar or stem models."""
import unittest
from xml.etree import ElementTree as ET

import numpy as np

from score_midi import midi
from score_xml import musicxml, playback_tempos
from vocal_score import (RATE, articulated_runs, attach, check_register,
                         guitar_register, melody, quantize, refine,
                         refine_intonation, rhythmic_bounds, syllable_edges)


def score():
    bars = [dict(tick=0, ticks=480, pickup=True, beats=[0., .5], bpm=120),
            dict(tick=480, ticks=1920, pickup=False, beats=[.5, 1., 1.5, 2., 2.5], bpm=120),
            dict(tick=2400, ticks=1920, pickup=False, beats=[2.5, 3.25, 4., 4.75, 5.5], bpm=80)]
    return dict(duration=5.5, ppq=480, tracks=[],
                clock=dict(bars=bars, meter=[4, 4], pulseTicks=480))


def sing(audio, start, end, key, vibrato=0):
    section = audio[round(start*RATE):round(end*RATE)]
    t = np.arange(len(section))/RATE
    hz = 440*2**((key-69+vibrato*np.sin(2*np.pi*5*t))/12)
    phase = np.cumsum(hz)*2*np.pi/RATE
    section[:] = .3*np.sin(phase)+.15*np.sin(2*phase)


class VocalTests(unittest.TestCase):
    def test_intonation_follows_sung_pitch_across_keys(self):
        for root in (48, 53, 62):
            backing = [{"notes": [{"midi": root+k} for k in (0, 2, 4, 5, 7, 9, 11)]*6}]
            for sung, expected in [(2, 2), (3, 3), (4, 4)]:
                audio = np.zeros(RATE)
                sing(audio, 0., .5, root+sung)
                events = [dict(tick=0, ticks=480, midi=root+3)]
                refine_intonation(events, audio, score()["clock"], backing)
                self.assertEqual(events, [dict(tick=0, ticks=480, midi=root+expected)])

    def test_intonation_preserves_chromatic_backing_and_repeated_alteration(self):
        backing = [{"notes": [{"midi": k} for k in (60, 62, 64, 65, 67, 69, 71)]*6}]
        audio = np.zeros(round(5.5*RATE))
        sing(audio, .5, .75, 62)
        events = [dict(tick=i*240, ticks=240, midi=k)
                  for i, k in enumerate([60, 62, 63, 65, 67]*2)]
        events[5:] = [dict(n, tick=n["tick"]+960) for n in events[5:]]
        refine_intonation(events, audio, score()["clock"], backing)
        self.assertEqual(events[2]["midi"], 63)
        chromatic = [{"notes": [{"midi": k} for k in range(48, 84)]}]
        refine_intonation(events[:5], audio, score()["clock"], chromatic)
        self.assertEqual(events[2]["midi"], 63)

    def test_late_pitch_lock_needs_continuous_vowel_after_rest(self):
        p = np.zeros((51, 3))
        p[15, 0] = .8
        p[16:23, 2] = .9
        def start():
            return rhythmic_bounds([(.44, .9)], [0., 1.], np.array([0, 960]), p)[0, 0]
        self.assertEqual(start(), 300)
        p[17:22, 2] = .1
        self.assertEqual(start(), 420)

    def test_weak_consonant_does_not_steal_vowel_onset(self):
        p = np.zeros((51, 3))
        p[19, 0] = .4
        p[23, 0] = .85
        p[:, 2] = .9
        bounds = rhythmic_bounds([(0., .4), (.4, 1.)], [0., 1.],
                                 np.array([0, 960]), p)
        self.assertEqual(bounds[0, 1], 450)
        self.assertEqual(bounds[0, 1], bounds[1, 0])

    def test_register_changes_only_after_a_long_rest(self):
        events = [dict(tick=t, ticks=240, midi=k) for t, k in
                  [(0, 50), (240, 66), (540, 52), (1800, 69), (2040, 72)]]
        guitar_register(events)
        self.assertEqual([n["midi"] for n in events], [62, 78, 64, 69, 72])

    def test_register_protects_high_notes_and_weights_sustains(self):
        events = [dict(tick=0, ticks=960, midi=50), dict(tick=960, ticks=60, midi=74)]
        guitar_register(events)
        self.assertEqual(events[0]["midi"], 50)
        events[1]["midi"] = 72
        guitar_register(events)
        self.assertEqual([n["midi"] for n in events], [62, 84])

    def test_slow_measured_attack_survives_xml_without_tuplets(self):
        probabilities = np.zeros((51, 3))
        probabilities[22, 0] = .95
        pairs = rhythmic_bounds([(0., .45), (.45, 1.)], [0., 1.],
                                np.array([0, 480]), probabilities)
        self.assertEqual(pairs.tolist(), [[0, 210], [210, 480]])
        data = score()
        data["vocals"] = [dict(tick=210, ticks=270, midi=69, velocity=85)]
        root = ET.fromstring(musicxml(data))
        self.assertFalse(root.findall(".//time-modification"))
        self.assertEqual(sum(int(n.findtext("duration")) for n in root.findall(".//note")
                             if n.find("pitch") is not None), 270)

    def test_repeat_requires_a_break_in_voicing(self):
        probabilities = np.zeros((50, 3))
        probabilities[:, 2] = .9
        probabilities[20, 0] = .8
        probabilities[14, 1] = .8
        sustained = [(0, 90, 60)]
        self.assertEqual(articulated_runs(sustained, probabilities), sustained)
        probabilities[15:20, 2] = .1
        self.assertEqual(articulated_runs(sustained, probabilities),
                         [(0, 30, 60), (40, 90, 60)])

    def test_low_phrase_needs_dominant_upper_fundamental(self):
        path = np.full(600, 60)
        path[160:440] = 48
        scores = np.full((600, 49), .6)
        phase = 2*np.pi*440*2**((48-69)/12)*np.arange(6*RATE)/RATE
        for lower, expected in [(.03, 60), (.25, 48)]:
            runs = [(250, 350, 48)]
            check_register(np.sin(2*phase)+lower*np.sin(phase), path, scores, runs)
            self.assertEqual(runs[0][2], expected)

    def test_octave_needs_spectral_and_register_evidence(self):
        for key in (45, 52, 57):
            t = np.arange(RATE)/RATE
            phase = 2*np.pi*440*2**((key-69)/12)*t
            scores = np.ones((100, 49))*.7
            path = np.full(100, key+12)
            path[30:70] = key
            for audio, expected in [(np.sin(2*phase), key+12),
                                    (np.sin(2*phase)+.85*np.sin(3*phase), key)]:
                runs = [(30, 70, key)]
                check_register(audio, path, scores, runs)
                self.assertEqual(runs[0][2], expected)

    def test_export_does_not_accumulate_bpm_rounding_errors(self):
        for beats, tempo in [(3, 64.4), (4, 96.6), (6, 121.25)]:
            seconds = 60*beats/tempo
            bars = [dict(ticks=480*beats, bpm=round(tempo),
                         beats=[.32+i*seconds, .32+(i+1)*seconds]) for i in range(100)]
            elapsed = np.cumsum([60*beats/bpm for bpm in playback_tempos(bars)])
            self.assertLess(max(abs(elapsed-np.arange(1,101)*seconds)), .03)

    def test_shared_edge_follows_vowel_without_splitting_a_note(self):
        probabilities = np.zeros((51, 3))
        probabilities[25, 0] = .9
        bounds = rhythmic_bounds([(0., .43), (.43, 1.)], [0., .5, 1.],
                                 np.array([0, 480, 960]), probabilities)
        self.assertEqual(bounds.tolist(), [[0, 480], [480, 960]])

    def test_low_voice_uses_bass_clef_without_pitch_shift_or_spurious_tuplets(self):
        data = score()
        data["vocals"] = [dict(tick=1140, ticks=660, midi=45, velocity=85)]
        root = ET.fromstring(musicxml(data))
        self.assertEqual(root.findtext(".//clef/sign"), "F")
        self.assertEqual(root.findtext(".//clef/line"), "4")
        self.assertIsNone(root.find(".//time-modification"))
        self.assertEqual(root.findtext(".//pitch/octave"), "2")
        self.assertEqual(root.findtext(".//pitch/step"), "A")
        self.assertEqual(sum(int(n.findtext("duration")) for n in root.findall(".//note")
                             if n.find("pitch") is not None), 660)

    def setUp(self):
        self.data = score()
        self.audio = np.zeros(round(5.5*RATE), dtype="f")

    def test_glide_and_duplicate_boundary_do_not_restrike_vowel(self):
        path = np.full(100, 60)
        path[:8] = 59
        path[36:44] = 61
        path[70:74] = 0
        edges = np.array([0, 8, 36, 44, 55, 70, 74, 100])
        notes = quantize(self.data["clock"], path, np.ones(100), np.zeros((100, 49)),
                         edges, None)
        self.assertEqual([(n["midi"], n["ticks"]) for n in notes], [(60, 960)])

    def test_clear_fast_steps_and_breath_are_preserved(self):
        path = np.repeat([60, 62, 64, 62, 0, 62], [12, 13, 12, 13, 12, 13])
        scores = np.zeros((75, 49))
        scores[np.arange(75), path-36] = .95
        levels = (path > 0).astype(float)
        notes = quantize(self.data["clock"], path, levels, scores,
                         np.array([0, 12, 25, 37, 50, 62, 75]), None)
        self.assertEqual([n["midi"] for n in notes], [60, 62, 64, 62, 62])
        self.assertEqual([n["tick"] for n in notes], [0, 120, 240, 360, 600])

    def test_no_extra_part(self):
        for audio in (None, self.audio, self.audio[:-500],
                      np.random.default_rng(7).normal(0, .12, len(self.audio))):
            attach(self.data, audio)
            self.assertNotIn("vocals", self.data)
        self.data["clock"] = None
        attach(self.data, self.audio)
        self.assertNotIn("vocals", self.data)

    def test_vibrato_repeated_syllables_and_tempo(self):
        sing(self.audio, 0, 1., 55, .45)
        sing(self.audio, 1.5, 2., 55)
        sing(self.audio, 2., 2.5, 60)
        sing(self.audio, 3.25, 4.75, 72)
        attach(self.data, self.audio)
        self.assertEqual([(n["tick"], n["ticks"], n["midi"]) for n in self.data["vocals"]],
                         [(0, 960, 55), (1440, 480, 55), (1920, 480, 60), (2880, 960, 72)])

    def test_tied_voice_with_drums(self):
        self.data["drums"] = [dict(tick=0, ticks=120, lane=0, velocity=80)]
        sing(self.audio, 0., 4., 69)
        attach(self.data, self.audio)
        root = ET.fromstring(musicxml(self.data))
        drums, voice = root.findall("part")
        kit, melody = root.findall("part-list/score-part")
        self.assertEqual({item.text for item in kit.findall("midi-instrument/volume")}, {"100"})
        self.assertEqual(melody.findtext("score-instrument/instrument-name"), "Acoustic Guitar")
        self.assertEqual(melody.findtext("midi-instrument/midi-program"), "26")
        self.assertEqual(melody.findtext("midi-instrument/volume"), "85")
        self.assertNotEqual(drums.get("id"), voice.get("id"))
        self.assertEqual(voice.findtext(".//clef/sign"), "G")
        self.assertIsNone(voice.find(".//technical"))
        self.assertEqual([sum(int(n.text) for n in m.findall("note/duration"))
                          for m in voice.findall("measure")], [480, 1920, 1920])
        self.assertEqual([e.get("type") for e in voice.findall(".//tie")],
                         ["start", "stop", "start", "stop"])
        data = midi(self.data)
        self.assertLess(data.index(bytes([0xb9, 7, 127])), data.index(bytes([0x99, 36, 80])))
        self.assertIn(bytes([0xcf, 25]), data)
        self.assertEqual(data.count(b"\x9f\x45"), 1)
        self.assertEqual(data.count(b"\x8f\x45"), 1)

    def test_sung_octave_is_preserved(self):
        sing(self.audio, 0, .5, 60)
        sing(self.audio, .5, 1., 72)
        sing(self.audio, 1., 1.5, 60)
        attach(self.data, self.audio)
        self.assertEqual([n["midi"] for n in self.data["vocals"]], [60, 72, 60])

    def test_second_and_third_harmonic_without_fundamental(self):
        t = np.arange(RATE)/RATE
        self.audio[:RATE] = .3*np.sin(2*np.pi*440*t)+.23*np.sin(2*np.pi*660*t)
        attach(self.data, self.audio)
        self.assertEqual([n["midi"] for n in self.data["vocals"]], [57])

    def test_quiet_bleed_before_entry(self):
        sing(self.audio, 0, 1., 68)
        self.audio[:RATE] *= np.linspace(.01, .19, RATE)
        sing(self.audio, 1., 2., 61)
        attach(self.data, self.audio)
        self.assertEqual([n["midi"] for n in self.data["vocals"]], [61])

    def test_no_notes_on_noise_between_vowels(self):
        for key in (48, 60, 72):
            data = score()
            sing(self.audio, 0, .5, key)
            sing(self.audio, 1., 1.5, key)
            self.audio[RATE//2:RATE] = np.random.default_rng(42).normal(0, .24, RATE//2)
            attach(data, self.audio)
            self.assertEqual([n["midi"] for n in data["vocals"]], [key, key])

    def test_noisy_chorus_and_short_vowel_with_context(self):
        for key in (12, 24, 36):
            scores = np.zeros((120, 49))
            scores[:30, key] = .92
            scores[45:67, key+2] = .36
            scores[78:86, key-2] = .61
            scores[96:, key] = .91
            path = melody(np.ones(120), scores)
            self.assertEqual(path[55], 36+key+2)
            self.assertEqual(path[82], 36+key-2)
            self.assertFalse(path[67:76].any())

    def test_consonant_splits_repeated_pitch_but_not_vibrato(self):
        levels = np.ones(60)
        levels[15] = .12
        levels[30] = .75
        levels[45] = .14
        self.assertEqual(list(syllable_edges(np.full(60, 62), levels)), [0, 15, 45, 60])

    def test_network_rearticulates_and_bridges_supported_pitch(self):
        path = np.full(100, 60)
        path[35:46] = 0
        path[76:] = 64
        scores = np.zeros((100, 49))
        scores[:76, 24] = .8
        scores[76:, 28] = .8
        predictions = np.zeros((51, 3))
        predictions[:, 2] = .9
        predictions[[0, 25], 0] = .8
        edges = refine(path, np.ones(100), scores, predictions)
        self.assertEqual(list(edges), [0, 50, 76, 100])
        self.assertTrue((path[:76] == 60).all())
        self.assertTrue((path[76:] == 64).all())

    def test_neural_activity_alone_cannot_create_notes(self):
        path = np.zeros(101, dtype=int)
        path[:22] = 60
        scores = np.zeros((101, 49))
        scores[:22, 24] = .9
        predictions = np.zeros((51, 3))
        predictions[:, 2] = 1
        predictions[[0, 12, 48], 0] = .9
        refine(path, np.ones(101), scores, predictions)
        # The measured vowel may extend by the two-frame smoothing radius.
        # No new syllable is supported at either subsequent onset.
        self.assertFalse(path[24:].any())
        self.assertEqual(np.count_nonzero(np.diff(path)), 1)
