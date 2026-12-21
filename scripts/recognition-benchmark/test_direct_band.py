import unittest
import xml.etree.ElementTree as ET

import numpy as np
from band_performance import backing_gain, refine_strokes, unique_hats
from direct_band import TUNING, append_band, finger, render_band, separate_singing
from vocal_score import rhythmic_bounds


class BandTest(unittest.TestCase):
    def test_stroke_timing_moves_only_whole_groups_inside_bar(self):
        grid = {
            "bars": [
                {"tick": i * 480, "ticks": 480, "beats": [i, i + 1]} for i in range(3)
            ],
            "pulseTicks": 480,
        }
        hits = [
            {"tick": tick, "lane": lane, "start": at}
            for tick, lane, at in [
                (120, 0, 0.37),
                (120, 3, 0.38),
                (240, 0, 0.50),
                (240, 3, 0.61),
                (480, 1, 0.87),
                (640, 3, 1.49),
                (960, 1, 2.04),
                (1020, 1, 2.23),
                (1080, 1, 2.25),
            ]
        ]
        starts = [h["start"] for h in hits]
        result = refine_strokes(hits, grid)
        self.assertEqual(
            [h["tick"] for h in result], [180, 180, 240, 240, 480, 720, 960, 1020, 1080]
        )
        self.assertEqual([h["start"] for h in result], starts)
        self.assertTrue(all(h["ticks"] > 0 for h in result))
        self.assertEqual(refine_strokes([], grid), [])

    def test_voice_and_guitar_may_play_in_unison(self):
        events = [
            {"start": t, "end": t + 0.3, "midi": p}
            for t, p in [(1, 63), (1.5, 65), (2, 67), (2.6, 70)]
        ]
        lead = [(e["start"], e["end"], e["midi"] + 12) for e in events[:3]]
        quiet = np.zeros(10)
        self.assertEqual(separate_singing(events, lead, quiet), events[3:])
        self.assertEqual(separate_singing(events, lead, np.ones(10)), events)
        self.assertEqual(separate_singing(events, lead[:2], quiet), events)
        self.assertEqual(separate_singing(events, lead, None), events)
        delayed = [(a + 0.15, b + 0.15, p) for a, b, p in lead]
        self.assertEqual(separate_singing(events, delayed, quiet), events)
        # Within a confirmed phrase a split vowel on a held guitar note
        # is redundant, but a different pitch is still an independent voice.
        extra = {"start": 1.16, "end": 1.29, "midi": 63}
        split = [dict(events[0], end=1.16), extra, *events[1:]]
        self.assertEqual(separate_singing(split, lead, quiet), events[3:])
        extra["midi"] = 62
        self.assertEqual(separate_singing(split, lead, quiet), [extra, events[3]])

    def test_single_hat_evidence_survives_once_but_real_roll_stays(self):
        grid = {
            "bars": [{"tick": 0, "ticks": 480, "beats": [0, 0.5]}],
            "pulseTicks": 480,
        }
        hits = [
            {"tick": tick, "lane": lane, "start": time, "velocity": 80}
            for tick, lane, time in [
                (180, 3, 0.235),
                (240, 0, 0.25),
                (240, 3, 0.25),
                (300, 3, 0.25),
            ]
        ]
        top = np.ones(101)
        self.assertEqual([h["tick"] for h in unique_hats(hits, grid, top)], [240, 240])
        top[49] = 0
        self.assertEqual(
            [h["tick"] for h in unique_hats(hits, grid, top)], [180, 240, 240]
        )

    def test_single_loud_strike_does_not_overpower_accompaniment(self):
        mix = np.full((32000, 2), 0.1)
        mix[0] = 1
        audio = np.ones(32000)
        self.assertAlmostEqual(backing_gain(mix, audio), 0.1)
        self.assertEqual(backing_gain(mix * 0, audio), 0)

    def test_performance_preserves_measured_onsets_and_shared_edge(self):
        times = []
        ticks = rhythmic_bounds(
            [(0.113, 0.316), (0.316, 0.503)], [0, 0.5, 1], [0, 480, 960], measured=times
        )
        self.assertEqual(times[0][1], times[1][0])
        self.assertEqual(ticks[0, 1], ticks[1, 0])
        bank = [(64, np.arange(40000), np.ones(40000))]
        events = [
            {
                "tick": ticks[0, 0],
                "start": times[0][0],
                "end": times[0][1],
                "string": 6,
                "midi": 64,
                "velocity": 90,
            }
        ]
        hits = [{"tick": 480, "start": 0.473, "lane": 1, "velocity": 100}]
        result = dict(render_band(16000, bank, {}, events, hits))
        self.assertEqual(np.flatnonzero(result["VocalGuitar"])[0], 1808)
        self.assertEqual(np.flatnonzero(result["VocalGuitar"])[-1], 5055)
        self.assertEqual(np.flatnonzero(result["Drums"])[0], 7568)

    def test_low_phrase_keeps_intervals_and_resets_after_rest(self):
        notes = [
            {"midi": p, "tick": t, "ticks": 120}
            for p, t in [(38, 0), (43, 240), (43, 1920)]
        ]
        finger(notes)
        self.assertEqual([n["midi"] for n in notes], [50, 55, 43])
        for n in notes:
            self.assertEqual(n["midi"], TUNING[6 - n["string"]] + n["fret"])

    def test_percussion_keys_and_empty_guitar(self):
        grid = {"bars": [{"tick": 0, "ticks": 1920, "pickup": False}], "meter": [4, 4]}
        hits = [{"tick": 480, "lane": i, "velocity": 90} for i in (0, 3)]
        for gp6 in (True, False):
            root = ET.fromstring("<score-partwise><part-list/></score-partwise>")
            append_band(root, grid, [], hits, gp6=gp6)
            self.assertEqual(int(root.findtext(".//midi-unpitched")), 36 if gp6 else 37)
            self.assertEqual(len(root.findall(".//staff-tuning")), 6)
            for part in root.findall("part"):
                self.assertEqual(
                    sum(
                        int(n.findtext("duration"))
                        for n in part.iter("note")
                        if n.find("chord") is None
                    ),
                    1920,
                )
