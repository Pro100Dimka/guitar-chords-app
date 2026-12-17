import unittest

from gtp_fusion import evaluate, variants


class FusionTests(unittest.TestCase):
    def test_one_onset_cannot_confirm_two_picks(self):
        stem = [[1., 60, 1.02], [1.06, 60, 1.09]]
        result = variants(stem, [[1.02, 60, 1.2]])
        self.assertEqual(result['intersection'], stem[:1])
        self.assertEqual(result['supported'], stem[:1])
        self.assertEqual(result['union'], stem)
        self.assertEqual(result['retrigger'], stem)

    def test_muted_and_repeated_chord(self):
        notes = [[0., 48, .39], [.4, 48, .8], [.41, 55, .8]]
        result = variants(notes, [notes[-1]])
        self.assertEqual(result['retrigger'], [notes[0], notes[2]])
        self.assertEqual(variants(notes, notes)['retrigger'], notes)

    def test_different_pitch_and_empty_stem(self):
        mix = [[1., 72, 1.2]]
        self.assertEqual(variants([], mix)['union'], mix)
        self.assertFalse(variants([[1., 60, 1.2]], mix)['intersection'])
        _, counts = evaluate([dict(start=1., midi=60)], mix)
        self.assertEqual(counts, (0, 1, 1, 0.))
