"""Run using the stem environment with NumPy and the native renderer."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import numpy as np

from examples import N, RATE, library
from mobile_score import resample
from separate import LABELS, digest, export
from student_stream import decoded_frames, render_during_decode


class ContinuousTest(unittest.TestCase):
    def test_alternating_slots_preserve_order_and_drain(self):
        from threading import Event
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            np.zeros((6, 2), 'f').tofile(path/'mix.f32')
            model = Mock()
            model.canContinueParallel.side_effect = [True, True, False]
            inputs = [np.empty((2, 2), 'f') for _ in range(2)]
            outputs = [np.zeros((2, 2), 'f') for _ in range(2)]
            started = Event()

            def predict(slot):
                outputs[slot][:] = inputs[slot]
                if slot:
                    started.set()

            def render(lib, folder, blocks):
                for i, (start, frames, data, last) in enumerate(blocks):
                    if i == 0:
                        self.assertTrue(started.wait(3))
                    self.assertEqual(start, 2*i)
                    self.assertEqual(last, i == 2)
                    np.testing.assert_array_equal(data, frames.T)
                return 6, 63

            model.predictSlot.side_effect = predict
            frames = ((2*i, np.full((2, 2), i+1, 'f'), i == 2) for i in range(3))
            with patch('student_stream._tensor', side_effect=inputs), patch(
                    'student_stream._outputs', side_effect=[(a, None) for a in outputs]), patch(
                    'student_stream.decoded_frames', return_value=frames), patch(
                    'student_stream.add_spectrum'), patch('student_stream.render_stems', render):
                render_during_decode(path, RATE, model, Mock())
            self.assertEqual([c.args[0] for c in model.predictSlot.call_args_list], [0, 1, 0])
            model.close.assert_called_once()

    def test_final_overlap_and_lookahead(self):
        stride = N-N//4
        for rate in (32000, RATE, 48000):
            with self.subTest(rate=rate), tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp)
                model = Mock()
                model.decoding.side_effect = [True]*5+[False]
                audio = np.random.default_rng(73).uniform(-.8, .8, (2100000, 2)).astype('f')
                audio.tofile(path/'mix.f32')
                expected = resample(audio, rate, RATE)
                written = ends = 0
                for start, frames, last in decoded_frames(path, rate, model, stride):
                    self.assertEqual(start, written)
                    np.testing.assert_array_equal(frames, expected[start:start+N])
                    written += len(frames) if last else stride
                    ends += int(last)
                    del frames
                self.assertEqual(ends, 1)
                self.assertEqual(written, len(expected))
                model.awaitDecoded.assert_called_once()

    def test_wait_for_confirmed_exact_end(self):
        with tempfile.TemporaryDirectory() as tmp, patch('student_stream.time.sleep') as sleep:
            path = Path(tmp)
            np.zeros((N, 2), 'f').tofile(path/'mix.f32')
            model = Mock()
            model.decoding.side_effect = [True, False]
            rows = list(decoded_frames(path, RATE, model, N-N//4))
            sleep.assert_called_once()
            self.assertEqual(len(rows), 1)
            self.assertTrue(rows[0][2])
            del rows

    def test_six_wavs_identical_to_render_after_decode(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            other = path/'reference'
            other.mkdir()
            model = Mock()
            model.decoding.side_effect = [True]*3+[False]
            model.canContinueParallel.return_value = False
            audio = np.random.default_rng(75).uniform(-.7, .7, (1190000, 2)).astype('f')
            audio.tofile(path/'mix.f32')
            x = np.empty((2, N), 'f')
            wave = np.empty((1, 6, 2, N), 'f')
            gain = np.arange(1, 7, dtype='f')[None, :, None, None]/8
            model.predict.side_effect = lambda: np.multiply(x, gain, out=wave)

            def blocks(samples, stride):
                for i in range(0, len(samples), stride):
                    chunk = samples[i:i+N]
                    x.fill(0)
                    x[:, :len(chunk)] = chunk.T
                    yield i, x*gain
                    if i+N >= len(samples):
                        break

            with patch('student_stream._tensor', return_value=x), patch(
                    'student_stream._outputs', return_value=(wave, None)), patch(
                    'student_stream.add_spectrum'), patch('separate.refine'):
                result = render_during_decode(path, 48000, model, library())
                self.assertEqual(result[2], 63)
                del result
                export(resample(audio, 48000, RATE), other, blocks)
            model.close.assert_called_once()
            for name in LABELS:
                self.assertEqual(digest(path/(name+'.wav')), digest(other/(name+'.wav')))


if __name__ == '__main__':
    unittest.main()
