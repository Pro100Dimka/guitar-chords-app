import unittest

from instrument_overlap import counts, instrument


class InstrumentOverlap(unittest.TestCase):
    def test_midi_groups(self):
        self.assertEqual([instrument(i) for i in (0, 8, 23, 24, 31, 32, 40)],
                         ["keys", "other", "keys", "guitar", "guitar", "bass", "other"])

    def test_unison_credit_and_octave_diagnostic(self):
        n = (0, 0.1, 51)
        groups = {"keys": [n], "other": [n], "bass": [(0, 0.1, 39)]}
        self.assertEqual(counts([n], [n], groups)["nonguitar"], 0)
        measured = counts([], [n], groups)
        self.assertEqual(measured["keys"], 1)
        self.assertEqual(measured["other"], 1)
        self.assertEqual(measured["nonguitar"], 1)
        self.assertEqual(measured["bass_octave"], 1)
        self.assertEqual(measured["bass"], 0)


if __name__ == "__main__":
    unittest.main()
