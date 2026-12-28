import unittest
import ctypes as ct
import json
import tempfile
from pathlib import Path
from unittest.mock import patch

import numpy as np
import ios_score
from mobile_score import beat_windows, mono, resample, tablature


class IOSAdapterTest(unittest.TestCase):
    def test_ios_runtime_preserves_audio_extensions_and_notices(self):
        import runpy
        import sys

        with patch.object(sys, "path", sys.path.copy()):
            build = runpy.run_path(str(Path(__file__).resolve().parents[2] / "ios/build-stems.py"))
        keep = build["runtime_file"]
        for platform in ("iphoneos", "iphonesimulator"):
            suffix = f".cpython-313-{platform}.so"
            for name in ("lib-dynload/_testcapi", "lib-dynload/xxlimited",
                         "lib-dynload/_ctypes_test", "numpy/_core/_multiarray_tests"):
                self.assertFalse(keep(Path(name + suffix)), name)
            for name in ("lib-dynload/_ctypes", "lib-dynload/_ssl", "numpy/_core/_multiarray_umath",
                         "numpy/fft/_pocketfft_umath", "numpy/random/_generator"):
                self.assertTrue(keep(Path(name + suffix)), name)
        for name in ("numpy/__init__.pyi", "numpy/random/_common.pxd", "numpy/conftest.py",
                     "ensurepip/__init__.py", "idlelib/editor.py", "tkinter/filedialog.py",
                     "turtle.py", "turtledemo/demo.py", "pydoc_data/topics.py"):
            self.assertFalse(keep(Path(name)), name)
        for name in ("numpy/__init__.py", "numpy/testing/__init__.py", "numpy/typing/__init__.py",
                     "numpy-2.5.2.dist-info/licenses/LICENSE.txt", "pydoc.py", "_pyrepl/pager.py"):
            self.assertTrue(keep(Path(name)), name)

    def test_coreml_uses_one_worker_and_records_cpu_retry(self):
        from unittest.mock import Mock
        from types import SimpleNamespace
        # Simulate the native return codes without loading an iPhone runtime.
        model = ios_score.Model.__new__(ios_score.Model)
        model.host = 1
        model.metrics = []
        model.capacity = lambda mode: 2
        model.open = lambda host: 2
        model.run = Mock(side_effect=[1, 2, 0])
        model.reserveSlot = lambda: True
        model.buffers = [SimpleNamespace(ctypes=SimpleNamespace(data=i)) for i in range(3)]
        model.start()
        self.assertIn("provider=CoreML", model.metrics[0])
        self.assertEqual(model.parallelWindows(), 1)
        model.predict()
        self.assertTrue(model.coreml)
        model.predict()
        self.assertFalse(model.coreml)
        self.assertIn("retried on CPU", model.metrics[-1])
        with self.assertRaisesRegex(RuntimeError, "inference failed"):
            model.predict()

    def test_ios_reports_only_timing_lines(self):
        def recognize(folder, rate, model):
            model.progress('Not a timing line')
            model.progress('HTDemucs inference_ms=420 windows=1 workers=1')
            model.progress('Stages total_ms=510 audio_ms=4000')
            return '{}'

        update = ct.CFUNCTYPE(ct.c_int, ct.c_void_p, ct.c_int)(lambda host, value: 1)
        with tempfile.TemporaryDirectory() as tmp, patch.object(ios_score, 'recognize', recognize), \
                patch.object(ios_score.sys, 'platform', 'ios'):
            docs = Path(tmp)/'Documents'
            docs.mkdir()
            folder = Path(tmp)/'tmp'/'stems-test'
            folder.mkdir(parents=True)
            functions = {name: ct.cast(update, ct.c_void_p).value
                         for name in ('open', 'run', 'release', 'update')}
            ios_score.analyze(folder, 44100, 1, functions)
            self.assertEqual((docs/'FreeTune-analysis.txt').read_text().splitlines(), [
                'Score generated', 'HTDemucs inference_ms=420 windows=1 workers=1',
                'Stages total_ms=510 audio_ms=4000'])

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
            capacity = model.capacity
            model.capacity = lambda _: 0
            model.start()
            try:
                model.capacity = capacity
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
            finally:
                model.close()
            model.start()
            try:
                source, (wave, spectrum) = model.slotBuffers(0)
                self.assertNotIsInstance(source, np.memmap)
                source.flat[0] = .125
                model.predict()
                self.assertEqual(wave.flat[0], .125)
                self.assertEqual(spectrum.flat[0], .25)
                model.completed(1, 3)
                model.completed(3, 3)
            finally:
                model.close()

        addresses = {key: ct.cast(fn, ptr).value for key, fn in functions.items()}
        with tempfile.TemporaryDirectory() as tmp, patch.object(ios_score, "recognize", recognize):
            with self.assertRaises(InterruptedError):
                ios_score.analyze(Path(tmp), 44100, 1, addresses)
        self.assertIsNone(ios_score.renderer())
        self.assertEqual(calls, ["released", 50, 100, "released"])


class PitchSchedulingTest(unittest.TestCase):
    def test_pcm16_rounding_and_saturation_across_blocks(self):
        from mobile_score import _pcm16
        audio = np.random.default_rng(7).uniform(-1.5, 1.5, 131079).astype('f')
        audio[65532:65540] = np.array([-32769, -32768, -1.5, -.5, .5, 1.5, 32766.5, 32768])/32768
        expected = np.clip(np.rint(audio*32768), -32768, 32767).astype('<i2')
        audio.flags.writeable = False
        for view in (slice(None), slice(None, None, -1), slice(0, 1), slice(0, 0)):
            pcm = _pcm16(audio[view])
            self.assertEqual(pcm.dtype, np.dtype('<i2'))
            self.assertTrue(pcm.flags.c_contiguous)
            np.testing.assert_array_equal(pcm, expected[view])

    def test_parallel_tracks_preserve_order_and_inputs(self):
        from threading import Event
        from mobile_score import _pitch_frames
        ready = Event()
        tracks = [np.full(16, n, 'f') for n in range(2)]

        def predict(lib, audio, pitch):
            self.assertTrue(pitch)
            if audio is tracks[0]:
                self.assertTrue(ready.wait(3))
            else:
                ready.set()
            return audio.copy()

        with patch('mobile_score.observe', predict):
            actual = list(_pitch_frames(None, tracks, True))
        np.testing.assert_array_equal(actual, tracks)

    def test_single_or_constrained_tracks_stay_serial(self):
        from mobile_score import _pitch_frames
        with patch('mobile_score.ThreadPoolExecutor') as pool, patch(
                'mobile_score.observe', side_effect=lambda lib, x, pitch: x):
            self.assertEqual(list(_pitch_frames(None, [1], True)), [1])
            self.assertEqual(list(_pitch_frames(None, [1, 2], False)), [1, 2])
            pool.assert_not_called()


class AndroidScoreTest(unittest.TestCase):
    def test_fast_triplets_keep_pulse_and_bar_times_within_editor_tempo_range(self):
        import score
        for length in (2, 3, 4):
            for step in (13, 14, 15, 16):
                with self.subTest(length=length, step=step):
                    frames = 10 + step*length*16
                    beat = np.zeros(frames)
                    down = np.zeros(frames)
                    beat[10::step] = 1
                    down[10::length*step] = 1
                    attacks = beat.copy()
                    for j in (1, 2):
                        attacks[10+round(j*step/3)::step] = 1
                    mix = np.zeros(frames*320)
                    mix[0] = 1  # Pickup before the first downbeat at 0.2 s.
                    args = (mix, None, None, [], np.column_stack((beat, down)), [])
                    with patch('score.evidence', return_value=(beat, down, attacks, down)):
                        desktop = score.decode_score(*args)['clock']
                        mobile = score.decode_score(*args, mobile=True)['clock']
                    self.assertEqual(desktop['meter'], [3*length, 8])
                    self.assertLessEqual(mobile['bpm'], 300)
                    self.assertEqual(mobile['meter'], [length, 4] if step < 15 else desktop['meter'])
                    self.assertEqual(mobile['bpm'], round((3000 if step < 15 else 4500)/step))
                    self.assertEqual([b['beats'] for b in mobile['bars']],
                                     [b['beats'] for b in desktop['bars']])
                    self.assertTrue(mobile['bars'][0]['pickup'])
                    self.assertEqual(len(mobile['bars']), 17)
                    tick = 0
                    for i, bar in enumerate(mobile['bars']):
                        self.assertEqual(bar['ticks'], (length if i else 1)*mobile['pulseTicks'])
                        self.assertEqual(bar['tick'], tick)
                        tick += bar['ticks']

    def test_mobile_score_matches_complete_export_and_retains_clock_fallback(self):
        import score
        import notation
        beats = np.full((500, 2), -6., 'f')
        beats[10::25, 0] = 5
        beats[10::100, 1] = 5
        guitars, heads = [], []
        for pitches in ((40, 47, 52), (57, 60, 64)):
            audio = np.zeros(160000, 'f')
            frames = np.zeros((1000, 177), 'f')
            frames[:, 0] = np.arange(len(frames))*.01
            for i in range(20, 950, 50):
                for n, midi in enumerate(pitches):
                    j = i+n if i%100 == 20 else i
                    t = np.arange(5600)/16000
                    audio[j*160:j*160+len(t)] += .1*np.sin(2*np.pi*440*2**((midi-69)/12)*t)
                    frames[j:j+65, midi-20] = .75
                    frames[j, midi+68] = .92
            guitars.append(audio)
            heads.append(frames)
        args = (sum(guitars), None, None, guitars, beats, heads)
        with patch('notation.trajectory', wraps=notation.trajectory) as trajectory:
            desktop = score.decode_score(*args)
            self.assertTrue(trajectory.called)
            trajectory.reset_mock()
            with patch('score.clock', wraps=score.clock) as clock:
                mobile = score.decode_score(*args, mobile=True)
                clock.assert_called_once()
            trajectory.assert_not_called()
        tab = tablature(mobile)
        self.assertTrue(tab['chords'] and tab['tracks'][0]['chords'])
        self.assertEqual(tab, tablature(desktop))
        with patch('score.clock', side_effect=[None, desktop['initialClock']]) as clock:
            fallback = score.decode_score(*args, mobile=True)
            self.assertIs(fallback['clock'], desktop['initialClock'])
            self.assertEqual(len(clock.call_args_list[1].args), 3)

    def test_wall_time_stages_partition_the_adapter_without_changing_payload(self):
        from mobile_score import recognize
        from unittest.mock import Mock
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            np.ones((8, 2), 'f').tofile(folder/'mix.f32')
            np.zeros(16, 'f').tofile(folder/'input')
            (folder/'Гитары.wav').touch()
            model, lib = Mock(), Mock()
            lib.stems_stride.return_value = 6
            tab = dict(grid=[dict(beats=[0., 1.])], chords=[], tempo=60, beatUnit=4)

            def render(x, target, blocks, **kwargs):
                list(blocks(x, 6))
                kwargs['on_cleaned']()

            with patch('mobile_score.library', return_value=lib), patch('mobile_score.N', 8), \
                    patch('mobile_score._outputs', return_value=(None, None)), \
                    patch('mobile_score.add_spectrum'), patch('mobile_score.export', render), \
                    patch('mobile_score.observe'), patch('mobile_score.read_stem', return_value=np.ones((8,2),'f')), \
                    patch('mobile_score.decode_score', return_value=dict(duration=1.)) as decode, \
                    patch('mobile_score.tablature', return_value=tab):
                result = json.loads(recognize(folder, 44100, model))
            self.assertTrue(decode.call_args.kwargs['mobile'])
            self.assertEqual(result, dict(engine='chroma-v2', duration=1., segments=[], tempo=60, stemScore=tab))
            line, = [c.args[0] for c in model.progress.call_args_list if c.args[0].startswith('Stages ')]
            values = dict(field.split('=') for field in line.split()[1:])
            total = int(values.pop('total_ms'))
            values.pop('audio_ms')
            self.assertEqual(list(values), ['separation_ms', 'cleanup_ms', 'split_ms',
                                            'pitch_ms', 'rhythm_wait_ms', 'score_ms'])
            self.assertEqual(total, sum(map(int, values.values())))

    def test_shared_tensor_and_file_fallback(self):
        import sys
        from unittest.mock import Mock
        from mobile_score import _tensor

        model = Mock()
        data = np.zeros(8, 'f')
        with patch.object(sys, 'getandroidapilevel', create=True), tempfile.TemporaryDirectory() as tmp:
            model.bufferAddress.return_value = data.ctypes.data
            shared = _tensor(Path(tmp), model, 'input2', 2, 4)
            model.bufferAddress.assert_called_once_with('input2', 32)
            shared[1, 2] = 3
            self.assertEqual(data[6], 3)
            data.tofile(Path(tmp)/'input')
            model.bufferAddress.return_value = 0
            np.testing.assert_array_equal(_tensor(Path(tmp), model, 'input', 2, 4), shared)

    def test_network_time_merges_overlaps_but_excludes_idle_gaps(self):
        from mobile_score import _inference_ms
        self.assertEqual(_inference_ms([(10, 12), (2, 6), (1, 4), (3, 5)]), 7000)
        self.assertEqual(_inference_ms([]), 0)

    def test_rhythm_overlap_respects_capacity_and_host_session(self):
        import sys
        from threading import Event
        from unittest.mock import Mock
        from mobile_score import recognize

        for android, capacity, windows in ((True, True, 6), (False, True, 3),
                                            (True, False, 6), (False, True, 2)):
            with self.subTest(android=android, capacity=capacity, windows=windows), tempfile.TemporaryDirectory() as tmp:
                folder = Path(tmp)
                np.ones((6*windows+2, 2), 'f').tofile(folder/'mix.f32')
                np.zeros(16, 'f').tofile(folder/'input')
                for name, count in [('mel', 1500*128), ('beats', 1500), ('downbeats', 1500)]:
                    np.zeros(count, 'f').tofile(folder/name)
                model, lib = Mock(), Mock()
                model.cleanupWorkers.return_value = 3
                model.bufferAddress.return_value = 0
                model.parallelWindows.return_value = 1
                model.reserveSlot.return_value = False
                model.slotBuffers.return_value = np.empty((2, 8), 'f'), (None, None)
                model.canContinueParallel.return_value = capacity
                lib.stems_stride.return_value = 6
                prepared = Event()
                events = []

                def observe(renderer, audio, mode):
                    events.append(('features', mode))
                    prepared.set()
                    return np.zeros((10, 128 if android else 2), 'f')

                def render(x, target, blocks, **kwargs):
                    for i, _ in blocks(x, 6):
                        if capacity and windows >= 3 and i == 6*(windows - windows//3):
                            self.assertTrue(prepared.wait(3))

                model.close.side_effect = lambda: events.append('close')
                model.startBeats.side_effect = lambda: events.append('beats')
                platform = (patch.object(sys, 'getandroidapilevel', create=True) if android
                            else patch.object(sys, 'platform', 'ios'))
                with platform, patch('mobile_score.N', 8), patch('mobile_score.library', return_value=lib), patch(
                        'mobile_score._outputs', return_value=(None, None)), patch('mobile_score.add_spectrum'), patch(
                        'mobile_score.export', render), patch('mobile_score.observe', observe):
                    with self.assertRaisesRegex(ValueError, 'No guitar detected'):
                        recognize(folder, 44100, model)
                expected = [('features', 2 if android else False), 'close']
                if not capacity or windows < 3:
                    expected.reverse()
                if android:
                    expected.extend(['beats', 'close'])
                    model.predictBeats.assert_called_once()
                self.assertEqual(events, expected)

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
                    result, prefix = _decode_prefix(folder, 6, model, None)
                    self.assertIsNone(prefix)
                    self.assertEqual(len(result), expected)
                    for j, block in enumerate(result):
                        np.testing.assert_array_equal(block, audio[6*j:6*j+8].T)
                self.assertEqual(synth.call_count, 8)
                self.assertEqual(model.awaitDecoded.call_count, 5)
                model.decoding.return_value = False
                self.assertEqual(_decode_prefix(folder, 6, model, None), ([], None))
            del source

    def test_partial_rate_conversion_matches_complete_file_at_every_boundary(self):
        from mobile_score import _decode_prefix, _filters, resample, RATE
        from unittest.mock import Mock

        with tempfile.TemporaryDirectory() as tmp, patch("mobile_score.N", 8190):
            folder = Path(tmp)
            source = np.memmap(folder/'input', 'f', 'w+', shape=(2, 8190))
            wave = np.empty_like(source)
            model = Mock()
            model.predict.side_effect = lambda: np.copyto(wave, source)
            model.decoding.return_value = True
            with patch("mobile_score._outputs", return_value=(wave, None)), patch("mobile_score.add_spectrum"):
                for rate in (22050, 32000, 48000, 96000):
                    radius, _ = _filters(rate, RATE)
                    need = 8191*rate//RATE + radius + 1
                    audio = np.random.default_rng(42).standard_normal((need*5, 2)).astype('f')
                    full = resample(audio, rate, RATE)
                    for length, expected in [(need-1, 0), (need, 1), (need*2, 2), (len(audio), 4)]:
                        audio[:length].tofile(folder/'mix.f32')
                        ready, prefix = _decode_prefix(folder, 6150, model, None, rate=rate)
                        self.assertEqual(len(ready), expected)
                        for i, block in enumerate(ready):
                            np.testing.assert_array_equal(block, full[i*6150:i*6150+8190].T)
                        np.testing.assert_array_equal(resample(audio, rate, RATE, prefix=prefix), full)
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

    def test_cancel_waits_for_inflight_tensor_before_unmapping(self):
        from threading import Event
        from mobile_score import _predictions
        sources = [np.empty((2, 8), 'f') for _ in range(2)]
        started, release, finished = Event(), Event(), Event()

        class Model:
            def predictSlot(self, slot):
                if slot == 1:
                    started.set()
                    if release.wait(2):
                        finished.set()

        with patch("mobile_score.N", 8):
            windows = _predictions(np.zeros((14, 2), 'f'), 6, Model(), sources, [None, None], 2)
            try:
                self.assertEqual(next(windows)[0], 0)
                self.assertTrue(started.wait(2))
            finally:
                release.set()
                windows.close()
            self.assertTrue(finished.is_set())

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


class GuitarEvidenceTest(unittest.TestCase):
    def test_harmonic_reset_requires_more_than_one_steady_partial(self):
        from fretboard import harmonic_attack
        t = np.arange(16000)/16000
        wave = np.sin(2*np.pi*220*t)
        self.assertFalse(harmonic_attack(np.column_stack([wave, wave]), .5, 57))
        chord = sum(np.sin(2*np.pi*220*i*t) for i in range(1, 6))
        chord[t < .5] = 0
        self.assertTrue(harmonic_attack(np.column_stack([chord, chord]), .5, 57))

    def test_tail_is_bounded_by_attack_and_needs_harmonics(self):
        from fretboard import follow_strings
        t = np.arange(32000)/16000
        x = (np.sin(2*np.pi*220*t)+np.sin(2*np.pi*440*t))*np.exp(-t)
        note = dict(start=0., end=.5, midi=57, string=3, fret=2, techniques=[])
        follow_strings([note], np.zeros((len(t), 2)), np.array([0., 1.4]), 2.)
        self.assertEqual(note["end"], .5)
        follow_strings([note], np.column_stack([x, x]), np.array([0., 1.4]), 2.)
        self.assertGreater(note["end"], .5)
        self.assertLessEqual(note["end"], 1.4)

    def test_decay_preserves_a_real_pick_and_new_chords(self):
        from fretboard import decay_picks
        t = np.arange(48000)/16000
        x = np.exp(-t)*np.sin(2*np.pi*200*t)
        stereo = np.column_stack([x, x])
        frames = np.zeros((258, 177))
        frames[:, 0] = np.arange(len(frames))*256/22050
        frames[:, 37:40] = .8
        events = [dict(start=frames[k, 0], frame=k, midi=57) for k in [20, 90]]
        self.assertEqual(decay_picks(events, frames, stereo), events[:1])
        frames[90, 125] = .9
        self.assertEqual(decay_picks(events, frames, stereo), events)
        frames[90, 125] = 0
        frames[:, 37] = 0
        self.assertEqual(decay_picks(events, frames, stereo), events)

    def test_repeated_dark_strokes_need_decay_and_preserve_let_ring(self):
        from performance_passes import guitar_accents, palm_mutes
        t = np.arange(3200)/16000
        pick = (np.sin(2*np.pi*120*t)+.1*np.sin(2*np.pi*890*t))
        times = [0, .2, .4, .6]
        self.assertFalse(palm_mutes(np.tile(pick, 4), 16000, times).any())
        notes = [dict(start=s, end=s+.1, midi=47, techniques=[]) for s in times]
        notes[0]["techniques"] = ["letRing"]
        guitar_accents(notes, np.tile(pick*np.exp(-12*t), 4))
        self.assertEqual(notes[0]["techniques"], ["letRing"])
        self.assertEqual(notes[1]["techniques"], ["palmMute"])
        # A dark backing layer cannot establish muting of a high melody.
        melody = [dict(start=s, end=s+.1, midi=72, techniques=[]) for s in times]
        guitar_accents(melody, np.tile(pick*np.exp(-12*t), 4))
        self.assertFalse(any(n["techniques"] for n in melody))


class LocalPerformanceTest(unittest.TestCase):
    def test_vocal_on_shared_grid(self):
        from mobile_score import vocal_part
        from test_vocal_score import score, sing
        audio = np.zeros(88000, dtype="f")
        data = score()
        vocal_part(audio, data)
        self.assertNotIn("vocals", data)
        sing(audio, .4, 1.4, 60)
        sing(audio, 2., 3., 64)
        sing(audio, 3.5, 4.7, 67)
        vocal_part(audio, data)
        melody = data["vocals"]
        from fretboard import STANDARD
        self.assertEqual([n["midi"] % 12 for n in melody], [0, 4, 7])
        for n in melody:
            self.assertEqual(n["midi"], STANDARD[6-n["string"]]+n["fret"])
            self.assertGreater(n["end"], n["start"])
            self.assertGreater(n["ticks"], 0)

    def test_measured_accents_and_short_notes_do_not_create_extra_attacks(self):
        from performance_passes import guitar_accents
        t = np.arange(16000)/16000
        channel = np.sin(440*2*np.pi*t)*.1
        channel[4000:5280] *= 3
        channel[8800:11200] = 0
        notes = [dict(start=x, end=x+.2) for x in (0., .25, .5, .75)]
        notes[2]["end"] = .58
        guitar_accents(notes, channel)
        self.assertEqual([n.get("accent") for n in notes], [None, "accent", "staccato", None])

    def test_mobile_package_contains_only_cpu_voice_path(self):
        import mobile_bundle
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            mobile_bundle.stage(root, [*mobile_bundle.MODULES, "ios_score"])
            self.assertIn("def analyse_cpu", (root/"vocal_score.py").read_text("utf8"))
            self.assertNotIn("import torch", (root/"vocal_score.py").read_text("utf8"))
            self.assertNotIn("def transcribe", (root/"score.py").read_text("utf8"))
            self.assertTrue((root/"performance_passes.py").exists())
            self.assertIn("def separate_attacks", (root/"performance_passes.py").read_text("utf8"))
            self.assertNotIn("def windows(", (root/"separate.py").read_text("utf8"))
            self.assertNotIn("def _technique_hints", (root/"notation.py").read_text("utf8"))

    def test_mobile_routing_preserves_notes_and_tuning(self):
        from performance_passes import route_phrases
        notes = [dict(start=i/4, end=i/4+.2, midi=m) for i,m in enumerate((60,62,64,62))]
        wave = np.zeros(48000)
        for n in notes:
            k = round(n["start"]*16000)
            hz = 440 * 2**((n["midi"]-69)/12)
            wave[k:k+3200] = np.sin(2*np.pi*hz*np.arange(3200)/16000)
        other = dict(start=2., end=2.25, midi=56)
        tracks = [dict(notes=part, setup=dict(tuning=[64,59], capo=i))
                  for i,part in enumerate((notes[:2], notes[2:]+[other]))]
        channels = (wave, np.zeros_like(wave))
        route_phrases(tracks, channels)
        self.assertEqual(tracks[0]["notes"], notes[:2])
        tracks[1]["setup"]["capo"] = 0
        route_phrases(tracks, channels)
        self.assertEqual([t["notes"] for t in tracks], [notes, [other]])

    def test_parallel_wav_matches_serial_even_under_pressure(self):
        import hashlib
        import separate
        lib = separate.library()
        stride, size = lib.stems_stride(), separate.N
        rng = np.random.default_rng(42)
        mix = rng.normal(0,.1,(size+2*stride+2000,2)).astype("f")
        y = rng.normal(0,.1,(1,6,2,size)).astype("f")

        def render(allowed):
            chunks = ((i, mix[i:i+size], y, i+size>=len(mix)) for i in range(0,4*stride,stride))
            with tempfile.TemporaryDirectory() as tmp:
                separate.render_stems(lib, Path(tmp), chunks, keep_all=True, allow_prefetch=allowed)
                return [hashlib.sha256((Path(tmp)/(label+".wav")).read_bytes()).digest()
                        for label in separate.LABELS]
        serial = render(None)
        self.assertEqual(render(lambda: True), serial)
        self.assertEqual(render(iter([True, False, True, False]).__next__), serial)
