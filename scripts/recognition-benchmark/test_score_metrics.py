import unittest
from score_metrics import match, note_stats, compare_bar_lines


class OneToOneScoring(unittest.TestCase):
    def test_one_prediction_cannot_match_two_reference_attacks(self):
        ref = [(0, .2, 52), (.04, .24, 52)]
        pred = [(.02, .22, 52)]
        self.assertEqual(len(list(match(ref, pred, .05))), 1)
        self.assertEqual(note_stats(ref, pred)["matches"], 1)
        self.assertEqual(note_stats(ref, pred)["missed"], 1)

    def test_two_replucks_remain_two_attacks(self):
        ref = [(0, .2, 52), (.06, .26, 52)]
        pred = [(.02, .22, 52), (.07, .27, 52)]
        self.assertEqual(note_stats(ref, pred)["matches"], 2)

    def test_octave_and_wrong_written_length_receive_no_credit(self):
        self.assertEqual(note_stats([(0,.2,52)], [(0,.2,64)])["matches"], 0)
        score = note_stats([(0,.2,52,.25)], [(0,.2,52,.5)])
        self.assertEqual(score["matches"], 1)
        self.assertEqual(score["notated_duration_recall"], 0)

    def test_one_predicted_barline_cannot_match_two_references(self):
        result, _ = compare_bar_lines([0, .1], [.05])
        self.assertEqual(result["bar_matches"], 1)


if __name__ == "__main__":
    unittest.main()
