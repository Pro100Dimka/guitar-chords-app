import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

import numpy as np
from fretboard import STANDARD
from metrical_score import (
    align_attacks,
    attack_plan,
    chunks,
    combine,
    playback_grid,
    quantize,
    save,
    subdivision,
    timeline,
)
from pulse import PPQ


class MeterTest(unittest.TestCase):
    def setUp(self):
        self.ctx = SimpleNamespace(ticks=np.arange(13) * 0.5, phase=0, count=4, key=0)
        self.setup = {"tuning": STANDARD, "capo": 0}

    def test_phase_and_complete_bars(self):
        self.ctx.phase = 1
        self.ctx.count = 3
        axis, bars = timeline(self.ctx, 6.3)
        self.assertEqual(axis[3], 0.5)
        self.assertGreaterEqual(axis[-1], 6.3)
        self.assertTrue(all(b["ticks"] == 3 * PPQ for b in bars))

    def test_playback_grid_compensates_rounding_and_uneven_pulses(self):
        for width in (3, 4):
            beats = np.arange(120 * width + 1) * (60 / 98.45)
            beats[1::width] += 0.15
            played, tempos = playback_grid(beats, width)
            self.assertLess(np.max(abs(played[::width] - beats[::width])), 0.016)
            np.testing.assert_allclose(
                np.diff(played), np.repeat(60 / np.array(tempos), width)
            )

    def test_subdivision(self):
        self.assertEqual(subdivision([0.01, 0.33, 0.66]), (3, [0, 1, 2]))
        self.assertEqual(subdivision([0, 0.49]), (2, [0, 1]))
        self.assertEqual(subdivision([0.01, 0.75]), (4, [0, 3]))

    def test_shared_pick_preserves_private_notes_and_triplets(self):
        axis = np.arange(4)
        for reverse in (False, True):
            tracks = [
                [(t, t + 0.1, 40, 1, 0, 0) for t in times]
                for times in ((0, 0.33, 0.66), (0, 0.33, 0.5, 0.75))
            ]
            if reverse:
                tracks.reverse()
            plans = [attack_plan(axis, notes) for notes in tracks]
            align_attacks(axis, *plans)
            for notes, plan in zip(tracks, plans, strict=True):
                events, _ = quantize(axis, notes, plan)
                ticks = [event["tick"] for event in events]
                self.assertEqual(len(set(ticks)), len(notes))
                self.assertEqual(ticks[:2], [0, PPQ // 3])
                self.assertEqual(
                    ticks[2:],
                    [2 * PPQ // 3] if len(notes) == 3 else [PPQ // 2, 3 * PPQ // 4],
                )

    def test_independent_patterns_keep_their_own_grid(self):
        axis = np.arange(3)
        for first, second in (
            ((0, 1 / 3, 2 / 3), (0, 0.25, 0.5, 0.75)),
            ((0, 0.33, 0.66), (0.01, 0.34, 0.5, 0.75)),
        ):
            plans = [
                attack_plan(axis, [(t,) for t in times]) for times in (first, second)
            ]
            before = [p.copy() for p in plans]
            align_attacks(axis, *plans)
            self.assertEqual(plans, before)

    def test_quantized_notes_do_not_share_string(self):
        events, _ = quantize(
            self.ctx.ticks, [(0, 0.35, 40, 1, 0, 0), (0.25, 0.5, 42, 1, 0, 2)]
        )
        self.assertEqual(events[0]["ticks"], events[1]["tick"])

    def test_slow_pulse_preserves_audible_syncopation(self):
        self.assertEqual(subdivision([0, 0.59], 0.8), (8, [0, 5]))
        self.assertEqual(subdivision([0, 0.59], 0.32), (2, [0, 1]))

    def test_only_short_release_subdivides_the_triplet(self):
        for end, step in [(0.12, PPQ // 6), (0.24, PPQ // 3)]:
            events, steps = quantize(
                np.arange(6) * 0.72,
                [
                    (0, end, 40, 1, 0, 0),
                    (0.24, 0.48, 42, 1, 0, 2),
                    (0.48, 0.72, 44, 1, 0, 4),
                ],
            )
            self.assertEqual(steps[0], step)
            self.assertEqual(events[0]["ticks"], step)
            self.assertEqual([e["tick"] for e in events], [0, PPQ // 3, 2 * PPQ // 3])

    def test_complete_triplet_spans_use_plain_notes(self):
        for count in (3, 6, 12):
            step = PPQ // count
            for start in range(0, PPQ, 3 * step):
                for end in range(start + 3 * step, PPQ + 1, 3 * step):
                    [(at, length, value)] = chunks(start, end, {0: step})
                    self.assertEqual((at, length), (start, end - start))
                    self.assertFalse(value.endswith("T"))
            if count > 3:
                left, right = chunks(step, 6 * step, {0: step})
                self.assertTrue(left[2].endswith("T"))
                self.assertFalse(right[2].endswith("T"))
                self.assertEqual(right[:2], (3 * step, 3 * step))

    def test_written_preview_joins_ties_and_checks_pitch(self):
        from score_preview import synthesize

        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            notes = [(0, 2.5, 40, 1, 0, 0)]
            save(folder / "GP6.xml", "Preview", self.ctx, 4, [(self.setup, notes)])
            samples = [(40, np.ones(300000))] * 6
            path = folder / "Expression.csv"
            path.write_text("header\nP1;1;0;1;;;40\n", encoding="utf-8")
            mix = synthesize(folder, samples)
            self.assertEqual(mix.shape, (40000, 2))
            np.testing.assert_array_equal(mix[:, 0], mix[:, 1])
            self.assertEqual(mix[31999, 0], mix[0, 0])
            path.write_text("header\nP1;1;0;1;;;42\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "does not match"):
                synthesize(folder, samples)

    def test_release_between_sixteenths_preserves_rest(self):
        events, _ = quantize(
            self.ctx.ticks, [(0, 0.1875, 40, 1, 0, 0), (0.25, 0.5, 42, 1, 0, 2)]
        )
        self.assertEqual(events[0]["ticks"], 3 * PPQ // 8)
        self.assertEqual(events[1]["tick"], PPQ // 2)

    def test_fast_eighths_do_not_need_thirty_second_tails(self):
        events, _ = quantize(
            np.arange(9) / 3, [(0, 0.125, 40, 1, 0, 0), (1 / 6, 1 / 3, 42, 1, 0, 2)]
        )
        self.assertEqual(events[0]["ticks"], PPQ // 2)

    def test_release_jitter_uses_existing_edge(self):
        events, _ = quantize(
            self.ctx.ticks, [(0, 0.235, 40, 1, 0, 0), (0.25, 0.5, 42, 1, 0, 2)]
        )
        self.assertEqual(events[0]["ticks"], PPQ // 2)

    def test_mixed_notation(self):
        notes = [(i / 6, (i + 1) / 6, 40, 1, 0, 0) for i in range(3)]
        notes.extend(
            [
                (0.5, 1.25, 45, 1, 1, 0),
                (0.5, 1.25, 50, 1, 2, 0),
                (1.75, 2.25, 55, 1, 3, 0),
            ]
        )
        with TemporaryDirectory() as tmp:
            first, extra, dest = (
                Path(tmp) / s for s in ("base.xml", "extra.xml", "all.xml")
            )
            save(first, "Test", self.ctx, 6, [(self.setup, notes)])
            save(extra, "Test", self.ctx, 6, [(self.setup, [])], True)
            combine(first, extra, dest)
            doc = ET.parse(dest)
            self.assertEqual(len(doc.findall("part")), 2)
            self.assertEqual(len(doc.findall(".//time-modification")), 3)
            self.assertEqual(len(doc.findall(".//tuplet")), 2)
            self.assertIsNotNone(doc.find(".//note/dot"))
            self.assertIsNotNone(doc.find(".//note/chord"))
            self.assertEqual(len(doc.findall(".//tie[@type='start']")), 1)
            self.assertEqual(len(doc.findall(".//tie[@type='stop']")), 1)
            self.assertEqual(len(doc.findall(".//rest[@measure='yes']")), 4)
            for m in doc.findall(".//measure"):
                self.assertEqual(
                    sum(
                        int(n.findtext("duration"))
                        for n in m.findall("note")
                        if n.find("chord") is None
                    ),
                    4 * PPQ,
                )
