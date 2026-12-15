import unittest
import ctypes as ct
import tempfile
from pathlib import Path
from unittest.mock import patch

import numpy as np
import ios_score
from mobile_score import beat_windows, resample, tablature


class IOSAdapterTest(unittest.TestCase):
    def test_ios_startup_failure_survives_work_folder_cleanup(self):
        with tempfile.TemporaryDirectory() as root:
            docs = Path(root) / "Documents"
            docs.mkdir()
            folder = Path(root) / "tmp" / "stems-test"
            folder.mkdir(parents=True)
            with patch.object(ios_score.sys, "platform", "ios"), patch.object(
                    ios_score, "_analyze", side_effect=ImportError(f"missing module in {root}")):
                with self.assertRaises(ImportError):
                    ios_score.analyze(folder, 44100, 1, {})
            folder.rmdir()
            log = (docs / "FreeTune-analysis.txt").read_text(encoding="utf8")
            self.assertIn("ImportError: missing module in <container>", log)
            self.assertNotIn(root, log)

    def test_callback_buffers_progress_and_cleanup(self):
        calls = []
        ptr = ct.c_void_p

        @ct.CFUNCTYPE(ct.c_int, ptr, ptr, ptr, ptr)
        def predict(host, source, wave, spectrum):
            ct.c_float.from_address(wave).value = ct.c_float.from_address(source).value
            ct.c_float.from_address(spectrum).value = .25
            return 1

        functions = dict(
            open=ct.CFUNCTYPE(ct.c_int, ptr)(lambda host: 1),
            run=predict,
            release=ct.CFUNCTYPE(None, ptr)(lambda host: calls.append("released")),
            update=ct.CFUNCTYPE(ct.c_int, ptr, ct.c_int)(
                lambda host, value: calls.append(value) or int(value < 100)),
            stems_stride=ct.CFUNCTYPE(ct.c_size_t)(lambda: 257985),
        )

        def recognize(folder, rate, model):
            self.assertEqual(ios_score.renderer().stems_stride(), 257985)
            model.start()
            try:
                np.memmap(folder/"input", "f", "r+")[0] = .5
                model.predict()
                self.assertEqual(np.memmap(folder/"wave", "f", "r")[0], .5)
                self.assertEqual(np.memmap(folder/"spectrum", "f", "r")[0], .25)
                model.completed(1, 3)
                model.completed(3, 3)
            finally:
                model.close()

        addresses = {key: ct.cast(fn, ptr).value for key, fn in functions.items()}
        with tempfile.TemporaryDirectory() as tmp, patch.object(ios_score, "recognize", recognize):
            with self.assertRaises(InterruptedError):
                ios_score.analyze(Path(tmp), 44100, 1, addresses)
        self.assertIsNone(ios_score.renderer())
        self.assertEqual(calls, [50, 100, "released"])


class AndroidScoreTest(unittest.TestCase):
    def test_pipeline_preserves_overlap_and_padding(self):
        from mobile_score import _predictions
        for count in (1, 2):
            buffers = [np.empty((2, 8), dtype='f') for _ in range(count)]
            source = np.empty_like(buffers[0])

            class Model:
                def predictSlot(self, slot):
                    buffers[slot][:] = source

                def predict(self):
                    self.predictSlot(0)

            for length in (3, 8, 9, 14, 27):
                x = np.arange(length*2, dtype='f').reshape(-1, 2)
                with patch("mobile_score.N", 8):
                    actual = [(i, y.copy()) for i, y in _predictions(x, 6, Model(), source, buffers)]
                self.assertEqual(len(actual), 1+(max(0, length-8)+5)//6)
                for j, (i, y) in enumerate(actual):
                    self.assertEqual(i, 6*j)
                    expected = np.zeros_like(source)
                    chunk = x[i:i+8]
                    expected[:, :len(chunk)] = chunk.T
                    np.testing.assert_array_equal(y, expected)

    def test_resample_repeated_phases_and_short_final_block(self):
        rng = np.random.default_rng(31)
        for source, target in [(22050, 44100), (44100, 16000), (48000, 44100)]:
            x = rng.standard_normal((16384*source//target+1, 2), dtype=np.float32)
            # A coprime ratio approximating the same rate can change rounding.
            # Exercise the original gather path with the exact same rates.
            expected = resample(x, source, target)
            with patch("mobile_score.math.gcd", return_value=1):
                reference = resample(x, source, target)
            np.testing.assert_array_equal(expected, reference)

    def test_beat_window_order_and_padding(self):
        for count in [50, 1488, 1489, 2976, 2977, 15961]:
            block = np.empty((1500, 128), 'f')
            features = np.arange(count, dtype='f')[:, None]
            beat, down = np.empty((2, 1500), 'f')
            def predict():
                beat[:] = block[:, 0]
                down[:] = np.arange(1500)
            output = beat_windows(features, block, predict, beat, down)
            np.testing.assert_array_equal(output[:, 0], features[:, 0])
            np.testing.assert_array_equal(output[:min(count, 1488), 1],
                                          np.arange(min(count, 1488))+6)
            if count > 1488:
                self.assertEqual(output[-1, 1], 1493)

    def test_bandlimited_stereo(self):
        t = np.arange(44100)/44100
        stereo = np.stack([np.sin(2*np.pi*f*t) for f in (440, 11000)], axis=1).astype('f')
        result = resample(stereo, 44100, 16000)
        self.assertEqual(result.shape, (16000, 2))
        self.assertLess(abs(result[50:-50, 1]).max(), .002)
        expected = np.sin(2*np.pi*440*np.arange(16000)/16000)
        self.assertLess(abs(result[50:-50, 0]-expected[50:-50]).max(), .002)

    def test_compound_pickup_and_duration(self):
        clock = dict(bpm=120, meter=[6, 8], bars=[
            dict(tick=0, beats=[0., .75], pickup=True),
            dict(tick=720, beats=[.75, 1.5, 2.25], pickup=False)])
        track = dict(setup=dict(tuning=[40,45,50,55,59,64], capo=2),
                     bars=[dict(chords=[]), dict(chords=[])],
                     notes=[dict(string=6, fret=0, tick=720, ticks=240,
                                 start=.76, end=1.5, techniques=['letRing'], kind='single')])
        tab = tablature(dict(clock=clock, tracks=[track]))
        self.assertEqual(tab['grid'][0]['beats'], [0., .25, .5, .75])
        self.assertEqual(tab['grid'][1]['tick'], 36)
        self.assertEqual(tab['tuning'][0], 42)
        self.assertEqual(tab['notes'][0]['duration'], 12)
        self.assertAlmostEqual(tab['notes'][0]['soundingSeconds'], .74)
