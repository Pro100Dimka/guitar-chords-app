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
from runner import export_mobile


class ExportTest(unittest.TestCase):
    def test_only_mobile_result_with_all_parts(self):
        grid = pulse(4)

        def part(midi, string):
            notes = [note(.2+i/6, .2+(i+1)/6, midi, string) for i in range(6)]
            articulation(np.zeros(3*16000), notes)
            rows = notate(notes, grid)
            notes[0]["fret"] = np.int64(notes[0]["fret"])
            return dict(notes=notes, bars=rows, setup=dict(tuning=list(STANDARD), capo=0))

        score = dict(duration=24, clock=grid, ppq=PPQ, tracks=[part(57, 3), part(45, 5)])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/"result.json"
            export_mobile(score, path)
            self.assertEqual(list(path.parent.iterdir()), [path])
            data = json.loads(path.read_text())
            self.assertEqual(set(data), {"engine", "duration", "tempo", "segments", "stemScore"})
            self.assertEqual(len(data["stemScore"]["notes"]), 6)
            self.assertEqual(len(data["stemScore"]["tracks"][0]["notes"]), 6)
