import unittest
from types import SimpleNamespace

import numpy as np
from evaluate_duet_releases import (
    by_role,
    lead_continuity,
    lead_errors,
    matches,
    read_score,
)


class DuetScoring(unittest.TestCase):
    def test_lead_diagnostics_do_not_steal_a_correct_rhythm_unison(self):
        ref = [(0, 0.1, p, 1) for p in (52, 54, 56, 58, 60, 62)]
        ref.append((0, 0.1, 56, 0))
        out = [
            ({}, [(0, 0.1, 54), (0, 0.1, 56)]),
            ({}, [(0, 0.1, 52), (0.09, 0.2, 58), (0, 0.1, 72)]),
        ]
        np.testing.assert_array_equal(lead_errors(ref, out), [1] * 6)
        np.testing.assert_array_equal(lead_errors(ref, []), [0, 0, 0, 0, 0, 6])
        np.testing.assert_array_equal(lead_errors([], out), np.zeros(6))

    def test_incomplete_chord_breaks_both_links_and_gaps_are_ignored(self):
        ref = [
            (t, t + 0.2, p, 1)
            for t, p in [(0, 55), (0.3, 60), (0.33, 64), (0.6, 62), (2, 64), (2.3, 65)]
        ]
        rhythm = [ref[2][:3]]
        lead = [note[:3] for note in ref if note[2] != 64 or note[0] > 1]
        out = [({}, rhythm), ({}, lead)]
        np.testing.assert_array_equal(lead_continuity(ref, out), [6, 6, 3, 1])
        np.testing.assert_array_equal(lead_continuity(ref, []), [6, 0, 3, 0])
        np.testing.assert_array_equal(lead_continuity(ref[:1], out), [1, 1, 0, 0])
        np.testing.assert_array_equal(lead_continuity([], out), [0, 0, 0, 0])

    def test_correct_pitch_in_wrong_part_is_not_a_lead_match(self):
        target = [(0.1, 0.5, 61, 1), (0.2, 0.8, 40, 0)]
        written = [({}, [(0.1, 0.5, 61), (0.2, 0.8, 40)])]
        np.testing.assert_array_equal(
            by_role(target, written), [[1, 2, 1, 1], [1, 0, 0, 0]]
        )

    def test_score_keeps_second_voice_and_quantizes_release(self):
        ctx = SimpleNamespace(ticks=np.arange(9) * 0.5, count=4, phase=0, key=0)
        from pathlib import Path
        from tempfile import TemporaryDirectory

        from fretboard import STANDARD
        from metrical_score import save

        setup = {"tuning": STANDARD, "capo": 0}
        out = [(setup, []), (setup, [(0, 0.19, 40, 1, 0, 0), (1.5, 2.5, 45, 1, 1, 0)])]
        with TemporaryDirectory() as folder:
            path = Path(folder) / "test.xml"
            save(path, "Example", ctx, 4, out)
            self.assertEqual(
                read_score(path, 0), [({}, []), ({}, [(0, 0.1875, 40), (1.5, 2.5, 45)])]
            )

    def test_one_attack_cannot_cover_two_notes(self):
        a = (0.2, 0.6, 52, 0)
        b = (0.22, 0.55, 52, 1)
        self.assertEqual(matches([a, b], [a]), 1)
        self.assertEqual(matches([a], [a, b]), 1)
        self.assertEqual(matches([a, b], [b, a], roles=True, releases=True), 2)

    def test_wrong_voice_and_release_are_distinct(self):
        ref = [(0.2, 1.2, 64, 0)]
        for note, expected in [
            ((0.2, 1.21, 64, 1), (1, 1, 0)),
            ((0.21, 1.5, 64, 0), (1, 0, 1)),
            ((0.45, 1.2, 64, 0), (0, 0, 0)),
            ((0.2, 1.2, 76, 0), (0, 0, 0)),
        ]:
            self.assertEqual(
                (
                    matches(ref, [note]),
                    matches(ref, [note], releases=True),
                    matches(ref, [note], roles=True),
                ),
                expected,
            )
        self.assertEqual(matches(ref, []), 0)
