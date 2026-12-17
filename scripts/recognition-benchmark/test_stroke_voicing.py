import unittest

from rhythm_edition import STANDARD, shapes
from stroke_voicing import phrase_shapes, pitch_votes, review_pulse


class StrokeTest(unittest.TestCase):
    def test_transposition_and_missing_octave(self):
        for shift in (-2, 0, 2, 5):
            for base in (40, 42, 45, 47):
                low = base + shift
                root = low % 12
                votes = [{low, low + 7, low + 12}, {low, low + 7}, {low, low + 7, low + 12}]
                labels = {i: (root, False, False) for i in range(3)}

                def review(labels=labels, shift=shift, votes=votes):
                    return phrase_shapes(
                        [0, 1, 2], [0, 0.25, 0.5], labels, shapes(), shift, votes, STANDARD
                    )

                self.assertEqual(sum(f >= 0 for f in review()[1]), 3)
                votes[0].remove(low + 12)
                votes[2].remove(low + 12)
                self.assertEqual(sum(f >= 0 for f in review()[1]), 2)
                votes[1] = set()
                self.assertNotIn(1, review())
                labels[1] = (root, True, False)
                self.assertFalse(review())

    def test_no_double_vote(self):
        self.assertEqual(pitch_votes([0, 0.1], [(0.05, 40), (0.05, 40), (0.9, 60)]), [{40}, set()])

    def test_bar_vote_needs_audio(self):
        owners = [i // 16 for i in range(80)]
        attacks = list(range(0, 80, 2))
        attacks.remove(32)
        votes = [set() for _ in owners]

        def review():
            return review_pulse(attacks, owners, votes, [0.6] * 80, [0.4] * 80)

        self.assertEqual(review(), attacks)
        votes[32] = {40, 47}
        self.assertEqual(review(), list(range(0, 80, 2)))

    def test_extra_and_syncopation(self):
        owners = [i // 16 for i in range(80)]
        attacks = sorted([*range(0, 80, 2), 7, 23])
        conf = [0] * 80
        conf[23] = 1
        result = review_pulse(attacks, owners, [set()] * 80, [0.1] * 80, conf)
        self.assertNotIn(7, result)
        self.assertIn(23, result)
