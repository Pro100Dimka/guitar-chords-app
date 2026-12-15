import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from compare_frozen_native import (
    UNASSIGNED, aligned_reference, comparison, event_rows, metrics, native_rows, run
)


def notes(*pairs):
    return [{"start": t, "end": t + .1, "midi": midi} for t, midi in pairs]


def rows(*pairs):
    return event_rows(notes(*pairs), "fixture", native=True)


class WholeRecordingAssignments(unittest.TestCase):
    def test_only_one_match_per_reference_or_prediction_and_duplicates_survive(self):
        data = metrics(rows((1, 60), (1.04, 60)),
                       rows((1.02, 60), (1.02, 60), (1.02, 60), (1, 72)),
                       [], .05)
        self.assertEqual(data["total"]["matches"], 2)
        self.assertEqual(data["total"]["extra"], 2)
        self.assertEqual(data["total"]["missed"], 0)
        self.assertEqual(data["competing_same_pitch_extras"], 1)
        self.assertEqual(data["exact_duplicate_predictions"][0]["count"], 3)
        # Two true unison attacks still count twice; exact duplicate rows
        # must not be collapsed or intrinsically classified as false.
        data = metrics(rows((1, 60), (1, 60)),
                       rows((1, 60), (1, 60)), [], .05)
        self.assertEqual(data["total"]["matches"], 2)
        self.assertEqual(data["total"]["extra"], 0)

    def test_cross_boundary_match_is_not_two_errors_and_gaps_are_counted(self):
        sections = [(1, 2, "verse"), (2, 3, "chorus")]
        data = metrics(rows((2.01, 60), (2.7, 61), (3.5, 62)),
                       rows((1.98, 60), (0.2, 60), (2.8, 59), (3.6, 71)),
                       sections, .05)
        self.assertEqual(data["sections"]["verse"]["matches"], 0)
        self.assertEqual(data["sections"]["verse"]["extra"], 0)
        self.assertEqual(data["sections"]["chorus"]["matches"], 1)
        self.assertEqual(data["sections"]["chorus"]["missed"], 1)
        self.assertEqual(data["sections"]["chorus"]["extra"], 1)
        self.assertEqual(data["sections"][UNASSIGNED]["extra"], 2)
        self.assertEqual(data["sections"][UNASSIGNED]["missed"], 1)
        self.assertEqual(data["total"]["predicted"], 4)

    def test_correct_counts_cannot_hide_a_regression_in_another_section(self):
        ref = rows((.2, 60), (1.2, 61))
        before = rows((1.2, 61), (.6, 77), (.7, 77))
        after = rows((.2, 60))
        out = comparison(ref, before, after, [(0, 1, "a"), (1, 2, "b")], .05)
        self.assertEqual(out["before"]["total"]["missed"], out["after"]["total"]["missed"])
        self.assertLess(out["after"]["total"]["extra"], out["before"]["total"]["extra"])
        self.assertIn({"scope": "section:b", "metric": "missed", "before": 0, "after": 1},
                      out["regressions"])
        self.assertEqual(out["previously_matched_reference_indices_lost"], [1])
        self.assertEqual(out["previously_missed_reference_indices_recovered"], [0])

    def test_frozen_time_maps_cannot_extrapolate_or_reverse(self):
        ref = {"notes": notes((1, 63)), "sections": [{"name": "x", "start": 0, "end": 3}]}
        aligned, sections = aligned_reference(ref, [[0, .5], [3, 4]], 5)
        self.assertAlmostEqual(aligned[0][0], .5 + 3.5 / 3)
        self.assertEqual(sections, [(.5, 4, "x")])
        for points in ([[0, .5], [2, 4]], [[0, 1], [3, .5]],
                       [[0, .5], [0, 4]], [[0, .5, 1], [3, 4]]):
            with self.subTest(points=points), self.assertRaises(ValueError):
                aligned_reference(ref, points, 5)

    def test_section_overlap_and_malformed_notes_fail_closed(self):
        r = {"notes": notes((.2, 60)), "sections": [
            {"name": "x", "start": 0, "end": 2},
            {"name": "y", "start": 1, "end": 3}]}
        with self.assertRaisesRegex(ValueError, "overlapping"):
            aligned_reference(r, None, 4)
        for p in ({"noteEvents": notes((.2, 128))},
                  {"noteEvents": notes((.2, 60.5))},
                  {"noteEvents": [{"start": float("nan"), "end": .3, "midi": 59}]},
                  {"noteEvents": [{"start": .2, "end": .1, "midi": 59}]},
                  {}, {"noteEvents": notes((4, 60))}):
            with self.subTest(packet=p), self.assertRaises(ValueError):
                native_rows(p, 4)

    def test_truncated_output_is_not_treated_as_clean_rest(self):
        for p in ({"noteEvents": [], "noteEventsTruncated": True},
                  {"noteEvents": [], "noteEventsCoverageEnd": 1},
                  {"noteEvents": [], "duration": 1}):
            with self.subTest(packet=p), self.assertRaises(ValueError):
                native_rows(p, 4)
        empty, coverage = native_rows({"noteEvents": []}, 4)
        self.assertEqual(empty, [])
        self.assertFalse(coverage["coverage_declared"])


class FrozenCorpus(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def write(self, name, obj):
        path = self.root / name
        path.write_text(json.dumps(obj), encoding="utf-8")
        return hashlib.sha256(path.read_bytes()).hexdigest()

    def song(self, name, split, reference, before, after):
        ref = name + "-reference.json"
        sha = self.write(ref, reference)
        packets = []
        for version, events in [("before", before), ("after", after)]:
            p = name + "-" + version + ".json"
            self.write(p, {"noteEvents": events, "duration": 4,
                           "noteEventsCoverageEnd": 4, "noteEventsTruncated": False})
            packets.append(p)
        return {"id": name, "split": split, "duration": 4, "reference": ref,
                "reference_sha256": sha, "before": packets[0], "after": packets[1]}

    def manifest(self, songs):
        self.write("manifest.json", {"schema_version": 1, "songs": songs})
        return self.root / "manifest.json"

    def test_improvement_passes_but_heldout_loss_fails(self):
        ref = {"notes": notes((.2, 60))}
        a = self.song("train", "train", ref, notes((.2, 60), (.6, 61)), notes((.2, 60)))
        b = self.song("test", "test", ref, notes((.2, 60)), notes((.2, 60)))
        m = self.manifest([a, b])
        report = run(m, require_holdout=True, require_coverage=True)
        self.assertTrue(report["passed"])
        self.assertTrue(report["heldout_present"])
        self.assertEqual(report["groups"][-1]["group"], "held_out")
        self.write(b["after"], {"noteEvents": [], "duration": 4,
                               "noteEventsCoverageEnd": 4, "noteEventsTruncated": False})
        report = run(m, require_holdout=True, require_coverage=True)
        self.assertFalse(report["passed"])
        self.assertTrue(any(f["song"] == "test" for f in report["failures"]))
        # CLI writes the failure report instead of silently reporting success.
        out = self.root / "report.json"
        proc = subprocess.run([sys.executable, str(Path(__file__).with_name("compare_frozen_native.py")),
                               str(m), "--output", str(out), "--require-holdout"],
                              capture_output=True, text=True)
        self.assertEqual(proc.returncode, 1, proc.stderr)
        self.assertFalse(json.loads(out.read_text())["passed"])

    def test_all_supplied_alignment_variants_must_pass(self):
        ref = {"notes": notes((.2, 60)), "time_maps":
               {"primary": None, "alternative": [[0, .08], [3.9, 3.98]]}}
        # Primary removes extra and restores correct onset. The independent
        # alternative regards that old attack as correct; its loss must fail.
        a = self.song("x", "test", ref, notes((.28, 60)), notes((.2, 60)))
        report = run(self.manifest([a]))
        self.assertFalse(report["passed"])
        variants = report["songs"][0]["variants"]
        self.assertFalse(variants["primary"]["regressions"])
        self.assertTrue(variants["alternative"]["regressions"])

    def test_checksum_mismatch_missing_files_duplicate_ids_and_missing_holdout_fail(self):
        ref = {"notes": notes((.2, 60))}
        a = self.song("x", "train", ref, notes((.2, 60)), notes((.2, 60)))
        m = self.manifest([a])
        with self.assertRaisesRegex(ValueError, "held-out"):
            run(m, require_holdout=True)
        with self.assertRaisesRegex(ValueError, "duplicate"):
            run(self.manifest([a, a]))
        m = self.manifest([a])
        self.write(a["reference"], {"notes": []})
        with self.assertRaisesRegex(ValueError, "checksum"):
            run(m)
        self.write(a["reference"], ref)
        (self.root / a["after"]).unlink()
        with self.assertRaises(FileNotFoundError):
            run(m)

    def test_explicit_coverage_requirement_detects_unverified_input(self):
        ref = {"notes": notes((.2, 60))}
        a = self.song("x", "test", ref, notes((.2, 60)), notes((.2, 60)))
        self.write(a["before"], {"noteEvents": notes((.2, 60))})
        with self.assertRaisesRegex(ValueError, "coverage metadata"):
            run(self.manifest([a]), require_coverage=True)


if __name__ == "__main__":
    unittest.main()
