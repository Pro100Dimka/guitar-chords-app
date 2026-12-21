import unittest
import xml.etree.ElementTree as ET

import numpy as np
from band_performance import backing_gain, refine_strokes, unique_hats
from direct_band import (
    TUNING,
    append_band,
    finger,
    render_band,
    separate_attacks,
    separate_singing,
    sync_notation,
)
from vocal_score import rhythmic_bounds


class BandTest(unittest.TestCase):
    def test_common_attack_moves_the_entire_stroke_and_syllable_boundary(self):
        axis = np.arange(3) * 0.5
        plans = [{0: ([0.25], [0.5], (2, [1]))} for _ in range(2)]
        events = [
            {"start": 0, "end": 0.25, "tick": 0, "ticks": 210},
            {"start": 0.25, "end": 0.5, "tick": 210, "ticks": 270},
        ]
        hits = [{"start": t, "tick": 210} for t in (0.25, 0.248)]
        sync_notation(axis, plans, events, hits)
        self.assertEqual(
            [(n["tick"], n["ticks"]) for n in events], [(0, 240), (240, 240)]
        )
        self.assertEqual([h["tick"] for h in hits], [240, 240])
        self.assertEqual([h["start"] for h in hits], [0.25, 0.248])

    def test_two_guitars_follow_a_more_accurate_drum_without_moving_other_picks(self):
        axis = np.arange(3) * 0.5
        plans = [{0: ([0.0, 0.1875], [0, 0.375], (4, [0, 2]))} for _ in range(2)]
        hits = [{"start": 0.1875, "tick": 180}]
        sync_notation(axis, plans, [], hits)
        for plan in plans:
            self.assertEqual(plan[0][2], (8, [0, 3]))
        self.assertEqual(hits[0]["tick"], 180)

    def test_sync_preserves_flam_rest_and_distinct_pick(self):
        axis = np.arange(3) * 0.5
        plans = [{0: ([0.25], [0.5], (2, [1]))}]
        hits = [{"start": 0.25, "tick": 210}, {"start": 0.28, "tick": 270}]
        events = [
            {"start": 0, "end": 0.24, "tick": 0, "ticks": 240},
            {"start": 0.25, "end": 0.5, "tick": 270, "ticks": 210},
        ]
        sync_notation(axis, plans, events, hits)
        self.assertEqual([h["tick"] for h in hits], [210, 270])
        self.assertEqual(events[1]["tick"], 270)
        self.assertEqual(plans[0][0][2], (2, [1]))
        separate = [{"start": 0.26, "tick": 270}]
        sync_notation(axis, plans, [], separate)
        self.assertEqual(separate[0]["tick"], 270)

    def test_unison_rejoins_metal_but_not_a_flam_or_open_hat(self):
        grid = {"pulseTicks": 480, "bars": [{"beats": [0, 0.48]}]}
        for lanes, expected in [
            ((0, 3), [120, 120]),
            ((2, 1), [60, 120]),
            ((3, 4), [60, 120]),
        ]:
            hits = [
                {"tick": 60, "start": 0.115, "lane": lanes[0]},
                {"tick": 120, "start": 0.12, "lane": lanes[1]},
            ]
            self.assertEqual(
                [h["tick"] for h in separate_attacks(hits, grid)], expected
            )

    def test_distinct_strokes_keep_unisons_and_neighboring_rolls(self):
        grid = {"pulseTicks": 480, "bars": [{"beats": [0, 0.5, 1]}]}
        hits = [
            {"tick": tick, "start": start, "lane": lane, "velocity": 83}
            for tick, start, lane in [
                (0, 0.01, 0),
                (0, 0.13, 1),
                (0, 0.12, 3),
                (240, 0.24, 0),
                (240, 0.26, 3),
                (420, 0.44, 1),
                (480, 0.43, 3),
                (480, 0.50, 0),
                (720, 0.75, 3),
                (720, 0.99, 0),
            ]
        ]
        heard = sorted((h["start"], h["lane"], h["velocity"]) for h in hits)
        result = separate_attacks(hits, grid)
        self.assertEqual(
            [h["tick"] for h in result],
            [0, 120, 120, 240, 240, 420, 480, 480, 720, 720],
        )
        self.assertEqual(
            heard, sorted((h["start"], h["lane"], h["velocity"]) for h in result)
        )
        self.assertTrue(all(h["ticks"] > 0 for h in result))

    def test_split_on_existing_triplet_grid(self):
        grid = {"pulseTicks": 480, "bars": [{"beats": [0, 0.6]}]}
        hits = [
            {"tick": 160, "start": 0.1, "lane": 1},
            {"tick": 160, "start": 0.2, "lane": 0},
        ]
        result = separate_attacks(hits, grid)
        self.assertEqual([h["tick"] for h in result], [80, 160])
        self.assertEqual(result[0]["ticks"], 80)

    def test_vocal_guitar_uses_only_envelope_inside_the_sung_note(self):
        axis = np.arange(32000)
        wave = np.sin(2 * np.pi * 220 * axis / 32000) * np.exp(-axis / 7000)
        bank = [(57, axis, wave)]
        events = [{"start": 0.1, "end": 0.9, "string": 6, "midi": 57, "velocity": 100}]
        voice = np.sin(2 * np.pi * 330 * np.arange(16000) / 16000)

        def play(source):
            return next(render_band(16000, bank, {}, events, [], vocal_audio=source))[1]

        dry, held = play(None), play(voice)
        np.testing.assert_array_equal(dry[:3200], held[:3200])
        np.testing.assert_array_equal(held[14400:], 0)
        np.testing.assert_array_equal(play(-voice), held)
        np.testing.assert_array_equal(play(voice * 0), dry)
        self.assertGreater(np.std(held[9600:12800]), 2 * np.std(dry[9600:12800]))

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
