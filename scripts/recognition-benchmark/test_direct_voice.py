import unittest
import xml.etree.ElementTree as ET
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
from direct_band import append_band, finger, vocal_tuning
from direct_voice import Singing, align, analyse, finish_analysis
from vocal_score import LOW, melodic_phrases


class VocalPart(unittest.TestCase):
    ctx = SimpleNamespace(ticks=np.arange(0, 5, 0.5), count=4, phase=0)

    def test_direct_uses_only_upstream_notes_including_repeated_syllables(self):
        audio = np.zeros(44100*4, dtype="f")
        singing = Singing(np.zeros(16000*4), [(0., .5, 60), (.5, .9, 60), (1.5, 2.5, 62)])
        mix = np.full((len(audio), 2), .25, dtype="f")
        with (patch.dict("os.environ", FREETUNE_DIRECT_VOICE="ctc-ce"),
              patch("separate.decode", return_value=mix) as decode,
              patch("direct_voice.transcribe", return_value=singing) as transcribe,
              patch("direct_voice.analyse_voice", side_effect=AssertionError),
              patch("direct_voice.quantize", side_effect=AssertionError)):
            result = finish_analysis(analyse(audio, "source.mp3"))
            decode.assert_called_once_with("source.mp3")
            transcribe.assert_called_once()
            self.assertIs(transcribe.call_args.args[0], audio)
            np.testing.assert_array_equal(transcribe.call_args.args[1], mix[:, 0])
            origin, (_, events) = align(result, self.ctx, 4, 1.)
        self.assertEqual(origin, 0.)
        self.assertEqual([(e["start"], e["end"], e["midi"]) for e in events], singing.notes)
        self.assertLess(events[1]["tick"]+events[1]["ticks"], events[2]["tick"])

    def test_silent_singing_output(self):
        _, (_, events) = align(Singing(np.zeros(64000), []), self.ctx, 4, .5)
        self.assertEqual(events, [])

    def test_vocal_guitar_preserves_low_phrase_and_high_notes(self):
        for low, step in ((36, "C"), (38, "D"), (40, "E")):
            with self.subTest(low=low):
                notes = [(0., .5, low), (.5, 1., 57), (3., 3.5, 83)]
                _, (grid, events) = align(Singing(None, notes), self.ctx, 4, 0.)
                finger(events, tuning=vocal_tuning(events))
                self.assertEqual([e["midi"] for e in events], [low, 57, 83])
                self.assertEqual((events[0]["string"], events[0]["fret"]), (6, 0))
                root = ET.fromstring("<score-partwise><part-list/></score-partwise>")
                append_band(root, grid, events, [], gp6=True)
                self.assertEqual(root.findtext('.//staff-tuning[@line="1"]/tuning-step'), step)
                self.assertEqual(root.findtext(".//note/pitch/step"), step)

    def test_ctc_requires_aligned_mix_and_never_retries_with_old_engine(self):
        from ctc_notes import transcribe

        voice = np.zeros(44100, dtype="f")
        with patch.dict("os.environ", FREETUNE_DIRECT_VOICE="ctc-ce"):
            with self.assertRaisesRegex(ValueError, "source song"):
                analyse(voice)
            with self.assertRaisesRegex(ValueError, "aligned"):
                transcribe(voice, voice[:-1])
            self.assertEqual(transcribe(voice, np.ones_like(voice)).notes, [])
            with (patch("separate.decode", return_value=np.zeros((len(voice), 2))),
                  patch("direct_voice.transcribe", side_effect=FileNotFoundError),
                  self.assertRaises(FileNotFoundError)):
                analyse(voice, "source.mp3")

    def test_short_repeats_and_rest_survive_rounding_and_xml(self):
        for bpm in (50, 80, 120, 180):
            with self.subTest(bpm=bpm):
                beat = 60 / bpm
                grid = dict(pulseTicks=480, meter=[4, 4], bars=[
                    dict(tick=0, ticks=1920, pickup=False, beats=np.arange(5)*beat)
                ])
                notes = [(0, .02, 60), (beat-.02, beat, 61), (beat, beat+.02, 61),
                         (beat+.04, beat+.06, 62), (4*beat-.02, 4*beat, 63)]
                events = Singing(np.zeros(0), notes).events(grid)
                self.assertEqual([e["midi"] for e in events], [60, 61, 61, 62, 63])
                self.assertTrue(all(e["ticks"] >= 30 for e in events))
                self.assertEqual(events[0]["tick"], 0)
                self.assertEqual(events[-1]["tick"]+events[-1]["ticks"], 1920)
                gaps = [b["tick"]-a["tick"]-a["ticks"] for a, b in zip(events, events[1:])]
                self.assertEqual(gaps[1], 0)
                self.assertGreaterEqual(gaps[2], 30)
                finger(events)
                root = ET.fromstring("<score-partwise><part-list/></score-partwise>")
                append_band(root, grid, events, [], gp6=True)
                self.assertEqual(sum(int(d.text) for d in root.findall(".//note/duration")), 1920)
                attacks = [n for n in root.findall(".//note[pitch]") if n.find('tie[@type="stop"]') is None]
                self.assertEqual(len(attacks), len(notes))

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
