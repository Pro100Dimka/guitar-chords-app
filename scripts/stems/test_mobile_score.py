import unittest
import ctypes as ct
import tempfile
from pathlib import Path
from unittest.mock import patch

import numpy as np
import ios_score
from mobile_score import beat_windows, mono, resample, tablature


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
            capacity=ct.CFUNCTYPE(ct.c_int, ct.c_int)(lambda mode: 1 if mode==1 else 2),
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
                self.assertEqual(model.cleanupWorkers(), 2)
                capacity = model.capacity
                model.capacity = lambda _: 0
                self.assertFalse(model.reserveSlot())
                model.capacity = capacity
                self.assertTrue(model.reserveSlot())
                self.assertTrue(model.reserveSlot())
                self.assertFalse(model.reserveSlot())
                model.slotBuffers(1)[0].flat[0] = .75
                model.slotBuffers(2)[0].flat[0] = .125
                model.predictSlot(2)
                self.assertEqual(model.slotBuffers(2)[1][0].flat[0], .125)
                model.predictSlot(1)
                self.assertEqual(model.slotBuffers(1)[1][0].flat[0], .75)
                self.assertEqual(np.memmap(folder/"wave", "f", "r")[0], .5)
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
    def test_decode_prefix_publishes_only_complete_stereo_windows(self):
        from mobile_score import _decode_prefix
        from unittest.mock import Mock
        with tempfile.TemporaryDirectory() as tmp, patch("mobile_score.N", 8):
            folder = Path(tmp)
            audio = np.arange(90, dtype='f').reshape(-1, 2)
            source = np.memmap(folder/'input', 'f', 'w+', shape=(2, 8))
            wave = np.empty_like(source)
            model = Mock()
            model.predict.side_effect = lambda: np.copyto(wave, source)
            model.decoding.return_value = True
            with patch("mobile_score._outputs", return_value=(wave, None)), patch(
                    "mobile_score.add_spectrum") as synth:
                for length, expected in [(7, 0), (8, 1), (13, 1), (14, 2), (45, 4)]:
                    audio[:length].tofile(folder/'mix.f32')
                    result = _decode_prefix(folder, 6, model, None)
                    self.assertEqual(len(result), expected)
                    for j, block in enumerate(result):
                        np.testing.assert_array_equal(block, audio[6*j:6*j+8].T)
                self.assertEqual(synth.call_count, 8)
                self.assertEqual(model.awaitDecoded.call_count, 5)
                model.decoding.return_value = False
                self.assertEqual(_decode_prefix(folder, 6, model, None), [])
            del source

    def test_prefix_and_tail_visit_each_start_once(self):
        from mobile_score import recognize
        from unittest.mock import Mock

        class Rendered(Exception):
            pass

        for length in (8, 9, 14, 15, 26, 27, 51):
            with self.subTest(length=length), tempfile.TemporaryDirectory() as tmp:
                folder = Path(tmp)
                audio = np.arange(length*2, dtype="f").reshape(-1, 2)
                audio.tofile(folder/"mix.f32")
                source = np.memmap(folder/"input", "f", "w+", shape=(2, 8))
                wave = np.empty_like(source)
                model = Mock()
                model.predict.side_effect = lambda: np.copyto(wave, source)
                model.decoding.return_value = True
                lib = Mock()
                lib.stems_stride.return_value = 6
                starts = []

                def render(x, target, blocks, **kwargs):
                    for start, block in blocks(x, 6):
                        starts.append(start)
                        expected = np.zeros_like(source)
                        chunk = audio[start:start+8]
                        expected[:, :len(chunk)] = chunk.T
                        np.testing.assert_array_equal(block, expected)
                    raise Rendered

                with patch("mobile_score.N", 8), patch("mobile_score.library", return_value=lib), patch(
                        "mobile_score._outputs", return_value=(wave, None)), patch(
                        "mobile_score.add_spectrum"), patch("mobile_score.export", render), patch(
                        "mobile_score.observe") as observe:
                    with self.assertRaises(Rendered):
                        recognize(folder, 44100, model, True)
                observe.assert_called_once()
                self.assertEqual(starts, list(range(0, length-8+6, 6)))
                self.assertEqual(model.predict.call_count, len(starts))
                model.start.assert_called_once()
                model.close.assert_called_once()
                del source

    def test_concurrent_windows_drain_in_order_when_load_increases(self):
        from threading import Event
        from mobile_score import _predictions
        sources = [np.empty((2, 8), 'f') for _ in range(3)]
        outputs = [np.empty_like(src) for src in sources]
        completed = Event()
        used = []

        class Model:
            def predictSlot(self, slot):
                if slot == 0 and not completed.wait(5):
                    raise AssertionError("third worker did not start")
                outputs[slot][:] = sources[slot]
                used.append(slot)
                if slot == 2:
                    completed.set()

            def canContinueParallel(self):
                return False

        x = np.arange(100, dtype='f').reshape(-1, 2)
        with patch("mobile_score.N", 8):
            actual = [(i, y.copy()) for i, y in _predictions(x, 6, Model(), sources, outputs, 3)]
        self.assertLess(used.index(2), used.index(0))
        self.assertEqual(used[3:], [2]*5)
        self.assertEqual([i for i, _ in actual], list(range(0, 43, 6)))
        for i, y in actual:
            np.testing.assert_array_equal(y, x[i:i+8].T)

    def test_inference_failure_drains_other_slots_before_release(self):
        from threading import Event
        from mobile_score import _predictions
        sources = [np.empty((2, 8), 'f') for _ in range(2)]
        done = Event()

        class Model:
            def predictSlot(self, slot):
                if slot == 0:
                    raise RuntimeError("inference failure")
                done.set()

        with patch("mobile_score.N", 8), self.assertRaisesRegex(RuntimeError, "inference failure"):
            list(_predictions(np.zeros((14, 2), 'f'), 6, Model(), sources, [None, None], 2))
        self.assertTrue(done.is_set())

    def test_pipeline_preserves_overlap_and_padding(self):
        from mobile_score import _predictions
        for count, workers in ((1, 1), (2, 1), (2, 2), (3, 3)):
            buffers = [np.empty((2, 8), dtype='f') for _ in range(count)]
            sources = [np.empty_like(y) for y in buffers]

            class Model:
                def predictSlot(self, slot):
                    buffers[slot][:] = sources[slot]

                def canContinueParallel(self):
                    return True

                def predict(self):
                    self.predictSlot(0)

            for length in (3, 8, 9, 14, 27):
                x = np.arange(length*2, dtype='f').reshape(-1, 2)
                with patch("mobile_score.N", 8):
                    actual = [(i, y.copy()) for i, y in _predictions(x, 6, Model(), sources, buffers, workers)]
                self.assertEqual(len(actual), 1+(max(0, length-8)+5)//6)
                for j, (i, y) in enumerate(actual):
                    self.assertEqual(i, 6*j)
                    expected = np.zeros_like(sources[0])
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

    def test_stereo_downmix_preserves_input_and_phase_fallback(self):
        x = np.random.default_rng(23).standard_normal((44101, 2)).astype('f')
        before = x.copy()
        np.testing.assert_array_equal(mono(x), x.mean(axis=1))
        np.testing.assert_array_equal(x, before)
        x[:, 0] = -.9*x[:, 1]
        np.testing.assert_array_equal(mono(x), x[:, 1])
        np.testing.assert_array_equal(mono(x[:, ::-1]), x[:, 1])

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
