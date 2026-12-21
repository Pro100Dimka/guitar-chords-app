import unittest

from evaluate_drums import GROUPS, evaluate, report, rhythm_counts


class DrumEvaluationTest(unittest.TestCase):
    def test_rhythm_collapses_unisons_but_does_not_chain_a_roll(self):
        truth = [(0., 36), (.02, 42), (.04, 38)]
        notes = [(.07, "ride"), (.01, "snare"), (.01, "kick")]
        self.assertEqual(report(rhythm_counts(truth, notes), ["rhythm"]),
                         "hit=1 miss=1 extra=1 F1=50.00")
        self.assertEqual(report(rhythm_counts(truth, notes, .05), ["rhythm"]),
                         "hit=2 miss=0 extra=0 F1=100.00")

    def test_unsupported_percussion_counts_for_timing_only(self):
        truth = [(0., "TMB"), (.2, "SST")]
        notes = [(0., "closed")]
        self.assertEqual(report(rhythm_counts(truth, notes), ["rhythm"]),
                         "hit=1 miss=1 extra=0 F1=66.67")
        strict, _ = evaluate(truth, notes)
        self.assertEqual(report(strict, [*GROUPS, "unsupported"]),
                         "hit=0 miss=2 extra=1 F1=0.00")

    def test_rhythm_never_credits_two_strokes_to_a_single_note(self):
        counts = rhythm_counts([(1., "SD"), (1.04, "CHH")], [(1.02, "open")])
        self.assertEqual(counts["rhythm", "hit"], 1)
        self.assertEqual(counts["rhythm", "miss"], 1)

    def test_missing_instruments_count_and_no_double_credit(self):
        truth = [(0., 44), (.02, 42), (.1, "TMB"), (.2, 51)]
        notes = [(.01, "closed"), (.2, "ride"), (.2, "ride")]
        counts, missed = evaluate(iter(truth), notes)
        self.assertEqual(missed, {42: 1, "TMB": 1})
        self.assertEqual(counts["ride", "extra"], 1)
        self.assertEqual(report(counts, GROUPS), "hit=2 miss=1 extra=1 F1=66.67")
        self.assertEqual(report(counts, [*GROUPS, "unsupported"]),
                         "hit=2 miss=2 extra=1 F1=57.14")

    def test_wrong_instrument_and_late_attack_are_misses(self):
        counts, missed = evaluate([(1., "PHH"), (2., "SDG")],
                                  [(1., "open"), (2.06, "snare")])
        self.assertEqual(missed, {"PHH": 1, "SDG": 1})
        self.assertEqual(counts["open", "extra"], 1)
        self.assertEqual(counts["snare", "extra"], 1)
