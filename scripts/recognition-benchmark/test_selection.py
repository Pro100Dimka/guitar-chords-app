"""Selection tests: metadata only, no reference notes or model inference."""
import json
import random
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from run_audio import balanced_guitarset


class TestDatasetSelection(unittest.TestCase):
    def test_standalone_synth_worker_reads_only_selected_inputs(self):
        runner = Path(__file__).resolve().with_name("run_audio.py")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "synth.tsv").write_text("id\tsplit\nexample\ttest\n")
            (root / "synth").mkdir()
            (root / "synth/example.pcm").write_bytes(bytes(32000))
            (root / "scripts").mkdir()
            analyzer = root / "scripts/analyze-local-song.py"
            analyzer.write_text(
                "import json\n"
                "def analyze_pcm(pcm, library, raw_output):\n"
                "    assert library.name == 'test.dll'\n"
                "    result = {'duration': len(pcm)/32000, 'elapsedSeconds': 0}\n"
                "    raw_output.write_text(json.dumps(result))\n"
                "    return result\n"
            )
            (root / "test.dll").touch()
            result = subprocess.run(
                [sys.executable, str(runner), str(root), "results",
                 "--library", "test.dll", "--dataset", "synth", "--stage", "raw", "-j", "1"],
                cwd=root, capture_output=True, text=True, timeout=30, check=False,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse((root / "gset").exists())
            raw = json.loads((root / "results/raw/example.json").read_bytes())
            self.assertEqual(raw["duration"], 1)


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

    def test_first_24_span_all_ten_training_families_and_multiple_tempi(self):
        data = [
            (f"{player:02d}_{family}-{tempo}-C_{take}", "train", "GuitarSet")
            for player in range(6)
            for family in (
                "BN1", "BN2", "Funk1", "Funk2", "Jazz1", "Jazz2",
                "Rock1", "Rock2", "SS1", "SS2"
            )
            for tempo in (82, 149)
            for take in ("comp", "solo")
        ]
        picked = balanced_guitarset(data)[:24]
        self.assertEqual(len(picked), 24)
        families = {item[0].split("_")[1].split("-")[0] for item in picked}
        self.assertEqual(families, {
            "BN1", "BN2", "Funk1", "Funk2", "Jazz1", "Jazz2",
            "Rock1", "Rock2", "SS1", "SS2"
        })
        for player in range(6):
            take_list = [item[0] for item in picked if item[0].startswith(f"{player:02d}_")]
            self.assertEqual(len(take_list), 4)
            self.assertEqual(sum(name.endswith("_comp") for name in take_list), 2)
            self.assertEqual(sum(name.endswith("_solo") for name in take_list), 2)
        self.assertEqual({item[0].split("-")[1] for item in picked}, {"82", "149"})
        self.assertCountEqual(balanced_guitarset(data), data)
        self.assertEqual(len(set(balanced_guitarset(data))), len(data))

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
                         ["00_F_comp", "00_F_solo", "01_F_comp"])

    def test_does_not_silently_mix_other_datasets(self):
        with self.assertRaises(ValueError):
            balanced_guitarset([("clip", "train", "Slakh")])


if __name__ == "__main__":
    unittest.main()
