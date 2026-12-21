import unittest

from evaluate_drums import GROUPS, evaluate, report


class DrumEvaluationTest(unittest.TestCase):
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
