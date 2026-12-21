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
from runner import direct_result, export_mobile


class ExportTest(unittest.TestCase):
    def test_direct_joint_clock_and_drum_threshold(self):
        from types import SimpleNamespace
        from xml.etree.ElementTree import fromstring

        ctx = SimpleNamespace(ticks=np.arange(36) / 2, count=4,
                              times=np.arange(36) / 2, chords=np.repeat([0, 1], 18))
        grid = dict(meter=[4, 4], bars=[
            dict(tick=i * 4 * PPQ, pickup=False, beats=np.arange(5) / 2 + i * 2)
            for i in range(9)])
        root = fromstring("""<score-partwise><part><measure><note>
            <duration>480</duration><pitch><step>E</step><octave>4</octave></pitch>
            <notations><technical><string>1</string><fret>0</fret></technical></notations>
            </note></measure></part></score-partwise>""")
        arranged = [(dict(tuning=STANDARD, capo=0), [(.01, .5, 64, 1, 5, 0)])]
        marks = [[(.01, 0, ["PM", "Accent"], [])]]
        hits = [dict(tick=i*4*PPQ, start=2*i, lane=0, velocity=90, ticks=PPQ) for i in range(9)]
        for count in (8, 9):
            data = direct_result(ctx, 18, arranged, marks, root, (grid, [], hits[:count]))
            tab = data["stemScore"]
            self.assertEqual(tab["notes"][0]["accent"], "accent")
            self.assertEqual(tab["notes"][0]["attackSeconds"], .01)
            self.assertEqual(tab["notes"][0]["techniques"], ["palmMute"])
            self.assertEqual([s["start"] for s in data["segments"]], [0, 9])
            self.assertEqual(bool(tab.get("tracks")), count > 8)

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
