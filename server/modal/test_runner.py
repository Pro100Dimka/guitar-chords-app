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
from runner import direct_result, export_mobile, split_direct


class ExportTest(unittest.TestCase):
    def test_failure_log_excludes_input_and_absolute_paths(self):
        from runner import failure_location
        try:
            raise ValueError("private upload")
        except ValueError as exc:
            line = failure_location(exc)
        self.assertIn("ValueError", line)
        self.assertIn("test_runner.py:", line)
        self.assertNotIn("private upload", line)
        self.assertNotIn(str(Path(__file__).parent), line)

    def test_modal_uses_desktop_analysis_options_without_mp3_rendering(self):
        import re
        from unittest.mock import patch
        import runner

        launcher = Path(__file__).resolve().parents[2] / "FreeTune-Direct-Vocals.cmd"
        command, = (line for line in launcher.read_text(encoding="utf-8").splitlines()
                    if "direct_cli.py" in line)
        expected = set(re.findall(r"--[a-z-]+", command)) - {"--audio"}
        with (patch("runner.subprocess.run"), patch("runner.Path.stat") as stat,
              patch("runner.separate.ACCELERATE", False), patch("runner.separate.FAST_CPU", False),
              patch("direct_cli.main") as main):
            stat.return_value.st_size = 44100 * 8 * 60
            runner.run()
        self.assertEqual(set(main.call_args.args[0][2:]), expected)
        self.assertIs(main.call_args.kwargs["on_score"], runner.save_direct)

    def test_split_preserves_drum_pan_for_the_desktop_analyzer(self):
        from unittest.mock import patch

        layers = np.arange(4*32*2, dtype="f").reshape(4, 32, 2)
        with (patch("runner.separate.decode", return_value=layers[0]),
              patch("runner.separate.session") as session,
              patch("direct_cli.stems", return_value=layers)):
            session.return_value.get_providers.return_value = ["CUDAExecutionProvider"]
            guitar, voice, drums, bass = split_direct("song.wav", True, True, [])
        np.testing.assert_array_equal(guitar, layers[0])
        np.testing.assert_array_equal(voice, layers[1].mean(axis=1))
        np.testing.assert_array_equal(drums, layers[2])
        np.testing.assert_array_equal(bass, layers[3].mean(axis=1))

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
