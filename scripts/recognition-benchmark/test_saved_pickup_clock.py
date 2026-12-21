"""End-to-end import/SQLite/reopen regression; no native inference or reference hints."""
import json
from pathlib import Path
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[2]


def run(events, bars, duration):
    packet = {
        "engine": "chroma-v2", "duration": duration, "tempo": 120,
        "segments": [{"start": 0, "end": duration, "chord": "N", "confidence": 0}],
        "rhythmGrid": {"confidence": .95, "bars": bars},
        "noteEventsVersion": 1, "noteEventsTruncated": False,
        "noteEvents": [{"start": t, "end": t + .1, "midi": [52, 55, 59][i % 3],
                        "noteEvidence": .9, "onsetEvidence": .9} for i, t in enumerate(events)],
    }
    return import_packet(packet)


def import_packet(packet):
    output = subprocess.run(
        ["node", str(ROOT / "scripts/recognition-benchmark/score.cjs"), str(ROOT)],
        input=json.dumps(packet)+"\n", text=True, capture_output=True, check=True, timeout=30,
    )
    result = json.loads(output.stdout)
    if result.get("reopenError"):
        raise AssertionError(result["reopenError"])
    return result


class SavedPickupClock(unittest.TestCase):
    def test_mobile_stem_score_survives_import_and_reopen(self):
        grid = [dict(tick=0, numerator=6, denominator=8, beats=[i/4 for i in range(7)])]
        tab = dict(version=3, tempo=120, sourceTempo=120, grid=grid, barCount=1,
                   beatsPerBar=6, beatUnit=8, notes=[dict(string=0, fret=0, tick=0, duration=12)])
        result = import_packet(dict(engine="chroma-v2", duration=1.5, tempo=120,
                                    segments=[], stemScore=tab))
        self.assertEqual(result["tab"]["grid"], grid)
        self.assertEqual(result["reopened"], result["tab"])

    def test_rejected_pickup_grid_stays_unmetered_through_save_and_reopen(self):
        for count in [3, 12]:
            with self.subTest(attacks=count):
                starts = [.2+i*.5 for i in range(count)]
                duration = count*.5+.5
                bars = [{"numerator": 3, "denominator": 4,
                         "beats": [.5+j*1.5+k*.5 for k in range(4)]}
                        for j in range((count+2)//3)]
                result = run(starts, bars, duration)
                tab = result["tab"]
                self.assertTrue(tab.get("unmetered"), "rejected grid manufactured a measured 4/4 score")
                self.assertNotIn("grid", tab)
                self.assertEqual(result["reopened"], tab)
                attacks = [n for n in tab["notes"] if "attackSeconds" in n]
                self.assertEqual(len(attacks), count)
                for observed, expected in zip(attacks, starts, strict=True):
                    self.assertAlmostEqual(observed["attackSeconds"], expected, places=6)
                    self.assertAlmostEqual(observed["soundingSeconds"], .1, places=6)

    def test_supported_pickup_keeps_its_meter_through_save_and_reopen(self):
        result = run([.2, .7, 1.2], [
            {"numerator": 3, "denominator": 4, "pickup": True, "beats": [0, .5]},
            {"numerator": 3, "denominator": 4, "beats": [.5, 1, 1.5, 2]},
        ], 2)
        self.assertEqual(result["tab"]["beatsPerBar"], 3)
        self.assertTrue(result["tab"]["grid"][0]["pickup"])
        self.assertEqual(result["reopened"], result["tab"])


if __name__ == "__main__":
    unittest.main()
