import unittest
from types import SimpleNamespace

import numpy as np
from chord_performance import chord_track, shapes
from fretboard import STANDARD, hand
from metrical_score import quantize, timeline
from tonal_context import LABELS


class PerformanceTest(unittest.TestCase):
    def test_transition_needs_a_run_on_each_side(self):
        from chord_performance import transition_cut

        for a, b in [("pick", "strum"), ("strum", "pick")]:
            self.assertEqual(transition_cut([a, a, b, b], a, b), 2)
            self.assertIsNone(transition_cut([a, b, b, b], a, b))
            self.assertIsNone(transition_cut([a, a, b, b], a, a))
            self.assertIsNone(transition_cut([a, a, b, b, a], a, b))

    def test_weak_outlier_does_not_break_span_but_distinct_fill_survives(self):
        from chord_performance import phrase_sequence

        self.assertEqual(
            phrase_sequence([3, 3, -0.4, 3, -3, 3, None, -3, 0.2, -3]),
            ["strum"] * 4 + ["pick", "strum", "rest"] + ["pick"] * 3,
        )

    def test_bar_plan_rejects_mixed_fresh_attacks(self):
        from chord_performance import check_plan

        bars = [{"ticks": 1920}] * 2
        chord = [{"tick": 0}] * 3
        pluck = [{"tick": 1920}]
        check_plan([chord + pluck, [{"tick": 0}]], bars, ["strum", "pick"])
        with self.assertRaises(ValueError):
            check_plan([chord + [{"tick": 1440}]], bars, ["strum", "pick"])
        with self.assertRaises(ValueError):
            check_plan([chord + pluck * 3], bars, ["strum", "pick"])

    def test_only_planned_direction_is_valid(self):
        from chord_performance import check_plan

        bars = [{"ticks": 1920}]
        changes = [{"tick": v} for v in (0, 480, 960, 960, 960, 1440, 1440, 1440)]
        check_plan([changes], bars, ["pick>strum"])
        with self.assertRaises(ValueError):
            check_plan([changes], bars, ["strum>pick"])
        with self.assertRaises(ValueError):
            check_plan([changes + [{"tick": 1680}]], bars, ["pick>strum"])
        with self.assertRaises(ValueError):
            check_plan([changes, [{"tick": 480}]], bars, ["pick>strum"], set())

    def test_shared_moving_voice_is_not_a_strum(self):
        from chord_performance import shared_plucks

        source = np.eye(88)[[28, 41, 34, 42]]
        other = source.copy()
        block = [(SimpleNamespace(time=i / 4), 0, i) for i in range(4)]
        copies = [(g, 1, i) for g, _, i in block]
        layers = [{"score": source}, {"score": other}]
        self.assertTrue(shared_plucks(block, copies, layers))
        source[:, [25, 32]] = 0.85
        self.assertFalse(shared_plucks(block, copies, layers))

    def test_long_short_tuplet_has_no_artificial_tie(self):
        from metrical_score import chunks

        self.assertEqual(list(chunks(0, 320, {0: 160})), [(0, 320, "1/4T")])
        self.assertEqual(list(chunks(320, 480, {0: 160})), [(320, 160, "1/8T")])

    def test_shared_origin_preserves_pulse_and_later_entry(self):
        ctx = SimpleNamespace(ticks=np.arange(0.1, 10, 0.5), count=4, phase=2)
        grid, bars = timeline(ctx, 9, 1.67)
        self.assertEqual(grid[0], 1.67)
        self.assertAlmostEqual(grid[1], 2.1)
        self.assertEqual(len(grid), len(bars) * 4 + 1)
        for t, expected in [(1.67, 0), (2.1, 480)]:
            events, _ = quantize(grid, [(t, t + 0.2, 40, 1, 0, 0)])
            self.assertEqual(events[0]["tick"], expected)

    def test_all_chords_have_playable_contiguous_grips(self):
        for i, name in enumerate(LABELS):
            candidates = shapes(i, STANDARD)
            self.assertTrue(candidates, name)
            _, shape, notes = candidates[0]
            self.assertIsNotNone(hand(shape))
            self.assertNotIn(
                -1,
                shape[
                    next(j for j, n in enumerate(shape) if n >= 0) : max(
                        j for j, n in enumerate(shape) if n >= 0
                    )
                    + 1
                ],
            )
            if name.endswith("5"):
                self.assertEqual(len(notes), 3)

    def test_repeated_stroke_uses_whole_grip(self):
        ctx = SimpleNamespace(
            times=[0], chords=[0], evidence=np.zeros((1, 12)), scale=np.ones(12, bool)
        )
        rows = []
        for t, p in [(0, 48), (0.3, 52), (0.6, 55)]:
            score = np.zeros(88)
            score[p - 21] = 1
            rows.append(
                (SimpleNamespace(time=t, score=score, notes=[(t, t + 0.3, p, 1)]), 0, 0)
            )
        notes, labels = chord_track(rows, ctx, STANDARD)
        self.assertEqual(len({shape for _, _, shape in labels}), 1)
        for t, _, shape in labels:
            stroke = [n for n in notes if n[0] == t]
            self.assertEqual(len(stroke), sum(f >= 0 for f in shape))
            self.assertEqual(len({n[1] for n in stroke}), 1)
