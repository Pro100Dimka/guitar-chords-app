"""Guitab to MusicXML contract, without model downloads or GPU inference."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
from direct_cli import main
from direct_guitab import tab, xml_events
from metrical_score import build_score
from pulse import PPQ
from third_party.guitab.guitar import OPEN_PITCH, STRINGS


class GuitabTest(unittest.TestCase):
    def test_guitab_without_tabgen(self):
        with (TemporaryDirectory() as tmp, patch("direct_guitab.export") as export,
              patch.dict("os.environ", FREETUNE_TABGEN="0", FREETUNE_DIRECT_GUITAR="guitab")):
            dest = Path(tmp) / "score"
            main(["input.mp3", str(dest), "--vocals"], splitter=None)
            export.assert_called_once_with(Path("input.mp3"), dest, None, band=True)

    def test_silent_bars_and_ties_across_other_strings(self):
        for meter in (3, 4):
            with self.subTest(meter=meter):
                beats = np.arange(0, 4 * meter + 1, dtype=float)
                clock = tab.BeatGrid(beats, beats[::meter])
                notes = [
                    {
                        "onset": 2 * meter - 1,
                        "offset": 2 * meter + 1,
                        "pitch": 43,
                        "string": 6,
                    },
                    {
                        "onset": 2 * meter - 0.5,
                        "offset": 2 * meter,
                        "pitch": 64,
                        "string": 1,
                    },
                ]
                events = xml_events(notes, clock)
                self.assertEqual(len(events), 2)
                self.assertEqual(events[0]["tick"], (2 * meter - 1) * PPQ)
                self.assertEqual(events[0]["ticks"], 2 * PPQ)
                ctx = SimpleNamespace(ticks=beats, count=meter, phase=0, key=0)
                setup = {"tuning": [OPEN_PITCH[s] for s in STRINGS], "capo": 0}
                with patch("metrical_score.quantize", side_effect=AssertionError):
                    root = build_score(
                        "Test",
                        ctx,
                        beats[-1],
                        [(setup, events)],
                        origin=0,
                        quantized=True,
                    )
                measures = root.findall("part/measure")
                self.assertIsNone(measures[0].find(".//pitch"))
                self.assertIsNotNone(measures[2].find(".//tie[@type='stop']"))
                self.assertEqual(measures[2].findtext(".//technical/string"), "6")
                self.assertEqual(measures[2].findtext(".//technical/fret"), "3")

    def test_empty_part_has_no_notes(self):
        self.assertEqual(xml_events([], tab.BeatGrid([], tempo=120)), [])
