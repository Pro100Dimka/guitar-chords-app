"""Tests for the research-only training and mobile synthesis boundary."""
import unittest
from pathlib import Path
import tempfile

import numpy as np

from examples import FRAMES, N, features, spectrum, windows


class StudentTests(unittest.TestCase):
    def test_matching_cannot_count_one_attack_twice(self):
        from compare_notes import align
        self.assertEqual(list(align([.01, .03], [.025], .05)), [(1, 0)])
        self.assertEqual(list(align([0., .05], [.04, .09], .05)), [(1, 1), (0, 0)])

    def test_pitch_and_fingering_are_separate(self):
        from compare_notes import compare
        tab = dict(tuning=[40, 45], grid=[dict(beats=[0.])], tempo=120,
                   beatsPerBar=4, beatUnit=4)
        event = dict(attackSeconds=.25, soundingSeconds=1., duration=24)
        result = compare(dict(tab, notes=[dict(event, string=0, fret=5)]),
                         dict(tab, notes=[dict(event, string=1, fret=0)]))
        self.assertEqual(result['matches'], 1)
        self.assertEqual(result['same_fingering'], 0)

    def test_stereo_transform(self):
        rng = np.random.default_rng(16)
        x = rng.normal(0, .05, (2, N)).astype('f')
        z = spectrum(x)
        a, b = features(z), features(z[::-1])
        self.assertEqual(a.shape, (FRAMES, 256, 16))
        np.testing.assert_array_equal(a[..., :4], b[..., :4])
        np.testing.assert_array_equal(a[..., 4:8], -b[..., 4:8])
        np.testing.assert_allclose(a[..., 8:12], b[..., 8:12], atol=1e-6)
        np.testing.assert_allclose(a[..., 12:], -b[..., 12:], atol=1e-6)
        self.assertTrue(np.isfinite(features(z*0)).all())

    def test_last_sample_and_padding(self):
        stride = N-N//4
        for length in [1, N, N+1, N+stride, N+stride+1]:
            audio = np.zeros((length, 2), 'f')
            audio[-1] = [1, -1]
            total = 0
            for start, buf, valid in windows(audio, stride):
                self.assertEqual(start, total)
                np.testing.assert_array_equal(buf[0, :, :valid].T, audio[start:start+valid])
                self.assertFalse(buf[0, :, valid:].any())
                total += valid if start+valid == length else stride
            self.assertEqual(total, length)

    def test_export_front_end_matches_teacher_examples(self):
        import torch
        from model import MaskNet, Separator

        net = MaskNet().eval()
        model = Separator(net)
        x = torch.randn(1, 2, N)*.1
        inputs = []
        hook = net.register_forward_pre_hook(lambda _, args: inputs.append(args[0]))
        with torch.no_grad():
            wave, spec = model(x)
        hook.remove()
        expected = spectrum(x[0].numpy())
        np.testing.assert_allclose(inputs[0][0].permute(1, 2, 0).numpy(),
                                   features(expected), atol=.001, rtol=.001)
        self.assertFalse(wave.any())
        actual = spec.reshape(6, 2, 2, 2049, FRAMES).sum(0).numpy()
        np.testing.assert_allclose(actual[:, 0].transpose(0, 2, 1), expected.real, atol=1e-6)
        np.testing.assert_allclose(actual[:, 1].transpose(0, 2, 1), expected.imag, atol=1e-6)

    def test_partial_training_set_rejected(self):
        from train import dataset
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            (path/'manifest.json').write_text('{"windows": 4}')
            with self.assertRaisesRegex(ValueError, 'Incomplete'):
                dataset([path])


if __name__ == '__main__':
    unittest.main()
