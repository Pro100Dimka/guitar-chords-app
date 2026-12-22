import unittest
import xml.etree.ElementTree as ET
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
from direct_band import append_band, finger
from direct_voice import Singing, align, analyse, finish_analysis
from vocal_score import LOW, melodic_phrases


class VocalPart(unittest.TestCase):
    ctx = SimpleNamespace(ticks=np.arange(0, 5, 0.5), count=4, phase=0)

    def test_direct_uses_only_upstream_notes_including_repeated_syllables(self):
        audio = np.zeros(44100*4, dtype="f")
        singing = Singing(np.zeros(16000*4), [(0., .5, 60), (.5, .9, 60), (1.5, 2.5, 62)])
        with (patch.dict("os.environ", FREETUNE_PHONEME_AST="1"),
              patch("direct_voice.transcribe", return_value=singing) as transcribe,
              patch("direct_voice.analyse_voice", side_effect=AssertionError),
              patch("direct_voice.quantize", side_effect=AssertionError)):
            result = finish_analysis(analyse(audio))
            transcribe.assert_called_once_with(audio)
            origin, (_, events) = align(result, self.ctx, 4, 1.)
        self.assertEqual(origin, 0.)
        self.assertEqual([(e["start"], e["end"], e["midi"]) for e in events], singing.notes)
        self.assertLess(events[1]["tick"]+events[1]["ticks"], events[2]["tick"])

    def test_silent_phoneme_output(self):
        _, (_, events) = align(Singing(np.zeros(64000), []), self.ctx, 4, .5)
        self.assertEqual(events, [])

    def test_retry_only_when_syllable_model_failed(self):
        audio = np.zeros(16000)
        fallback = (
            np.zeros(100),
            np.ones(100),
            np.ones((100, 49)),
            [0, 100],
            None,
            audio,
        )
        scores = np.zeros((50, 3))
        with patch("direct_voice.boundaries", side_effect=[None, scores]) as predict:
            self.assertIs(finish_analysis(fallback), fallback)
            with patch("direct_voice.refine", return_value=[0, 45, 100]) as refine:
                result = finish_analysis(fallback)
                refine.assert_called_once()
            self.assertIs(result[4], scores)
            self.assertEqual(result[3], [0, 45, 100])
            self.assertIs(result[5], audio)
            self.assertIs(finish_analysis(result), result)
            self.assertEqual(predict.call_count, 2)

    def test_short_returning_pitch_between_two_attacks(self):
        path = np.repeat([60, 62, 0, 60, 62], [25, 24, 5, 7, 35])
        levels = np.where(path, 0.7, 0.04)
        scores = np.full((len(path), 49), 0.8)
        probabilities = np.zeros((48, 3))
        probabilities[:, 2] = 0.9
        probabilities[31, 0] = 0.85

        def phrases():
            return melodic_phrases(
                path,
                levels,
                scores,
                np.array([0, 25, 49, 54, 61, 96]),
                probabilities,
                [0.0, 0.5, 1.0],
                [0, 480, 960],
                fast_syllables=True,
            )

        # A continuous glide with one late onset peak remains one vowel.
        self.assertNotIn((54, 61, 60), phrases())
        levels[60:62] = 0.15
        self.assertIn((54, 61, 60), phrases())
        probabilities[31, 0] = 0
        self.assertNotIn((54, 61, 60), phrases())
        probabilities[31, 0] = 0.85
        scores[54:61, 60 - LOW] = 0.2
        self.assertNotIn((54, 61, 60), phrases())
        scores[54:61, 60 - LOW] = 0.8
        path[61:] = 60
        self.assertEqual(phrases()[-1], (54, 96, 60))

    def test_no_singer(self):
        origin, (grid, events) = align((np.zeros(400),), self.ctx, 4, 0.5)
        self.assertEqual(origin, 0.5)
        self.assertFalse(events)
        self.assertEqual(grid["bars"][0]["beats"][0], origin)

    def test_two_short_articulated_steps_keep_the_landing(self):
        path = np.repeat([55, 0, 55, 60, 57], [36, 9, 9, 10, 25])
        probabilities = np.zeros((45, 3))
        probabilities[:, 2] = 0.9
        probabilities[27, 0] = 0.8
        scores = np.full((len(path), 49), 0.75)
        scores[54:64, 60 - LOW] = 0.53
        notes = melodic_phrases(
            path,
            np.where(path, 0.7, 0.02),
            scores,
            np.array([0, 36, 45, 54, 64, 89]),
            probabilities,
            [0.0, 0.5, 1.0],
            [0, 480, 960],
            fast_syllables=True,
        )
        self.assertEqual(notes[-3:], [(45, 54, 55), (54, 64, 60), (64, 89, 57)])

    def test_earlier_voice_and_tied_pitch(self):
        note = {"tick": 1440, "ticks": 960, "midi": 69, "velocity": 90}
        with patch("direct_voice.quantize", return_value=[note]):
            origin, (grid, events) = align((np.ones(400),), self.ctx, 4, 1)
        self.assertEqual(origin, 0)
        root = ET.fromstring(
            '<score-partwise><part-list><score-part id="P1"/></part-list></score-partwise>'
        )
        finger(events)
        append_band(root, grid, events, [], gp6=True)
        voice = root.find("part")
        self.assertEqual(voice.get("id"), "P2")
        self.assertEqual([n.get("type") for n in voice.iter("tie")], ["start", "stop"])
        for bar in voice.findall("measure"):
            self.assertEqual(sum(int(d.text) for d in bar.iter("duration")), 1920)
