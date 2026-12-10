"""Selection tests: metadata only, no reference notes or model inference."""
import random
import unittest

from run_audio import balanced_guitarset


class TestBalancedGuitarSet(unittest.TestCase):
    def inputs(self):
        return [
            (f"{player:02d}_Pattern{family}_comp", "train", "GuitarSet")
            for player in range(6)
            for family in range(6)
        ] + [
            (f"{player:02d}_Pattern{family}_solo", "train", "GuitarSet")
            for player in range(6)
            for family in range(6)
        ]

    def test_first_24_cover_six_players_and_both_take_types(self):
        data = self.inputs()
        random.Random(913).shuffle(data)
        result = balanced_guitarset(data)[:24]
        self.assertEqual(len(result), 24)
        self.assertEqual(len(set(result)), 24)
        for player in range(6):
            subset = [x for x in result if x[0].startswith(f"{player:02d}_")]
            self.assertEqual(len(subset), 4)
            self.assertEqual(sum(x[0].endswith("_comp") for x in subset), 2)
            self.assertEqual(sum(x[0].endswith("_solo") for x in subset), 2)
        self.assertEqual(result, balanced_guitarset(list(reversed(data)))[:24])

    def test_full_selection_keeps_every_take_without_duplicates(self):
        data = self.inputs()
        result = balanced_guitarset(data)
        self.assertCountEqual(result, data)
        self.assertEqual(len(result), len(data))

    def test_uneven_player_counts_are_not_dropped(self):
        data = [
            ("00_F_comp", "train", "GuitarSet"),
            ("00_F_solo", "train", "GuitarSet"),
            ("01_F_comp", "train", "GuitarSet"),
        ]
        result = balanced_guitarset(data)
        self.assertEqual([x[0] for x in result],
                         ["00_F_comp", "01_F_comp", "00_F_solo"])

    def test_does_not_silently_mix_other_datasets(self):
        with self.assertRaises(ValueError):
            balanced_guitarset([("clip", "train", "Slakh")])


if __name__ == "__main__":
    unittest.main()
