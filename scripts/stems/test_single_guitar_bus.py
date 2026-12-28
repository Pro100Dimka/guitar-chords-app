import sys
import tempfile
import unittest
import weakref
from pathlib import Path
from unittest.mock import patch

import numpy as np

import separate


class SingleGuitarBusTests(unittest.TestCase):
    def test_mobile_releases_each_reference_before_loading_the_next(self):
        from cleanup import MIN_CLEAN_SAMPLES

        for n in (MIN_CLEAN_SAMPLES-1, MIN_CLEAN_SAMPLES):
            with self.subTest(samples=n), tempfile.TemporaryDirectory() as tmp:
                folder = Path(tmp)
                (folder / "Гитары.wav").touch()
                mix = np.zeros((n, 2), dtype="f")
                loaded = {}

                def read(path):
                    if path.stem == "Гитары":
                        return mix
                    self.assertTrue(all(ref() is None for ref in loaded.values()))
                    audio = np.zeros_like(mix)
                    loaded[path.stem] = weakref.ref(audio)
                    return audio

                def echo(audio):
                    self.assertTrue(all(ref() is None for ref in loaded.values()))
                    return 0, 0

                with (
                    patch.object(sys, "getandroidapilevel", create=True),
                    patch.object(separate, "read_stem", read),
                    patch("cleanup.spectral_copy", lambda x, *args, **kwargs: x),
                    patch("cleanup.echo", echo),
                    patch("polish.polish", lambda x, report: x),
                ):
                    separate.refine(None, mix, None, folder, 63, diagnostics=False, single_bus=True)
                names = [name for name in separate.LABELS if name != "Гитары"]
                self.assertEqual(list(loaded), names if n >= MIN_CLEAN_SAMPLES else [])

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
