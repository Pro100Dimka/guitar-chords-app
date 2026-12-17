import unittest
import numpy as np

from gtp_pilot import split
from gtp_predict import deframe
from trace_guitar_stages import confirm_attacks


class PilotTests(unittest.TestCase):
    def test_overlap_keeps_both_edges_without_repeating_frames(self):
        windows = [np.arange(1001)+i*500 for i in range(3)]
        np.testing.assert_array_equal(deframe(windows, 319999), np.arange(1999))
        np.testing.assert_array_equal(deframe(windows[:1], 16000), np.arange(100))

    def test_split(self):
        names = [f'{i:02d}_{j}.jams' for i in range(6) for j in range(60)]
        train, test = split(names)
        self.assertEqual(len(train), 300)
        self.assertTrue(all(n.startswith('05_') for n in test))
        self.assertFalse(set(train) & set(test))
        with self.assertRaises(ValueError):
            split(names[:-1]+[names[0]])

    def test_no_unmatched_or_duplicate_confirmations(self):
        notes = [dict(start=t, midi=m) for t, m in [(1., 60), (1.06, 60), (1.01, 48)]]
        result = confirm_attacks(notes, [[1.02, 60, 1.5], [1.4, 48, 1.6]])
        self.assertEqual([n.get('innerOctave', False) for n in result], [True, False, False])
        self.assertNotIn('innerOctave', notes[0])

    def test_timing_is_matched_one_to_one(self):
        notes = [dict(start=t, midi=60) for t in (1., 1.05)]
        result = confirm_attacks(notes, [[.96, 60], [1.01, 60]])
        self.assertTrue(all(n.get('innerOctave') for n in result))
