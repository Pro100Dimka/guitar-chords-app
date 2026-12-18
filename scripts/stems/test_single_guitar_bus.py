import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

import separate


class SingleGuitarBusTests(unittest.TestCase):
    def test_panorama_only_for_diagnostics_or_split(self):
        audio = np.zeros((64, 2), dtype="f")
        for diagnostics, single_bus in [(False, True), (True, True), (False, False)]:
            with (
                patch.object(separate, "library"),
                patch.object(separate, "render_stems", return_value=(len(audio), 16)),
                patch.object(separate, "refine") as refine,
                patch("profiles.observe") as observe,
            ):
                separate.export(audio, None, diagnostics=diagnostics, single_bus=single_bus)
                if diagnostics or not single_bus:
                    observe.assert_called_once_with(audio)
                    self.assertIs(refine.call_args.args[2], observe.return_value)
                else:
                    observe.assert_not_called()
                    self.assertIsNone(refine.call_args.args[2])

    def test_keeps_cleaned_stereo_without_spatial_split(self):
        raw = np.zeros((64, 2), dtype="f")
        cleaned = np.full_like(raw, [0.25, -0.5])
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            guitar = folder / "Гитары.wav"
            guitar.touch()
            with (
                patch.object(separate, "read_stem", return_value=raw),
                patch("cleanup.clean", return_value=cleaned),
                patch("polish.polish", return_value=cleaned),
                patch("guitar_parts.split") as split,
            ):
                separate.refine(None, raw, None, folder, 16, diagnostics=False, single_bus=True)
            split.assert_not_called()
            self.assertEqual(list(folder.glob("*.wav")), [guitar])
            np.testing.assert_array_equal(separate.read_stem(guitar), cleaned)
