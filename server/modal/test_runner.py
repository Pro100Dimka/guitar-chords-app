"""Exercise the mobile export with the same score as desktop compact mode."""
import json
from pathlib import Path
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/stems"))
from test_score import pulse, note
from fretboard import STANDARD
from pulse import PPQ
from notation import articulation, notate
from runner import DESKTOP_DEFAULTS, export_mobile


class ExportTest(unittest.TestCase):
    def test_server_ensemble_defaults(self):
        # Modal still runs the original ensemble independently of Direct.
        options = {
            "FREETUNE_GRIP_SYNTHESIS": "1",
            "FREETUNE_POSITION_EDITION": "1",
            "FREETUNE_EXPERIMENTAL_LEAD": "all",
            "FREETUNE_RHYTHM_TRACK": "1",
            "FREETUNE_DRIVE_STRUMS": "1",
            "FREETUNE_PHRASE_VOICING": "1",
            "FREETUNE_PHRASE_RANGES": "1",
            "FREETUNE_CHORD_REGISTER": "1",
            "FREETUNE_OUTER_VOICES": "1",
            "FREETUNE_MUTED_STROKES": "1",
            "FREETUNE_CHORD_RELEASE": "1",
            "FREETUNE_HELD_VOICING": "1",
        }
        self.assertEqual(options, DESKTOP_DEFAULTS)

    def test_only_mobile_result_with_all_parts(self):
        grid = pulse(4)

        def part(midi, string):
            notes = [note(.2+i/6, .2+(i+1)/6, midi, string) for i in range(6)]
            articulation(np.zeros(3*16000), notes)
            rows = notate(notes, grid)
            notes[0]["fret"] = np.int64(notes[0]["fret"])
            return dict(notes=notes, bars=rows, setup=dict(tuning=list(STANDARD), capo=0))

        score = dict(duration=24, clock=grid, ppq=PPQ, tracks=[part(57, 3), part(45, 5)])
        score["drums"] = [dict(lane=6, tick=0, ticks=PPQ // 2, start=0, velocity=80)]
        keys = [36, 40, 53, 62, 67, 84]
        score["vocals"] = [dict(midi=k, tick=i*150, ticks=90, velocity=87)
                           for i, k in enumerate(keys)]
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/"result.json"
            export_mobile(score, path)
            self.assertEqual(list(path.parent.iterdir()), [path])
            data = json.loads(path.read_text())
            self.assertEqual(set(data), {"engine", "duration", "tempo", "segments", "stemScore"})
            self.assertEqual(len(data["stemScore"]["notes"]), 6)
            self.assertEqual(len(data["stemScore"]["tracks"][0]["notes"]), 6)
            drums = data["stemScore"]["tracks"][1]
            self.assertEqual(drums["instrument"], "drums")
            self.assertEqual(drums["notes"][0]["velocity"], 80)
            vocals = data["stemScore"]["tracks"][2]
            self.assertEqual(vocals["trackName"], "Вокал")
            self.assertEqual(vocals["grid"], drums["grid"])
            self.assertEqual([vocals["tuning"][n["string"]]+n["fret"]
                              for n in vocals["notes"]], keys)
            for i, n in enumerate(vocals["notes"]):
                self.assertEqual((n["tick"], n["duration"], n["velocity"]), (i*7.5, 4.5, 87))
                self.assertTrue(0 <= n["fret"] <= 24)
