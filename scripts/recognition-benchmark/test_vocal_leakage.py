import unittest

from vocal_leakage import labelled_extras


class VocalLeakage(unittest.TestCase):
    def test_guitar_has_priority_and_vocal_matches_are_one_to_one(self):
        n = (0.0, 0.2, 56)
        self.assertEqual(labelled_extras([n], [n], [n]), (0, 0))
        self.assertEqual(labelled_extras([n], [n, n, n], [n]), (2, 1))

    def test_no_octave_credit_or_looser_window(self):
        voice = [(0.0, 0.2, 56)]
        notes = [(0, 0.2, 68), (0.051, 0.2, 56)]
        self.assertEqual(labelled_extras([], notes, voice), (2, 0))
        self.assertEqual(labelled_extras([], [(0.05, 0.2, 56)], voice), (1, 1))


if __name__ == "__main__":
    unittest.main()
