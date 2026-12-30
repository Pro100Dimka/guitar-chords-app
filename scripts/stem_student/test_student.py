"""Tests for the research-only training and mobile synthesis boundary."""
import unittest
from pathlib import Path
import tempfile

import numpy as np

from examples import FRAMES, N, features, spectrum, windows


class StudentTests(unittest.TestCase):
    def test_sparse_rotary_six_sources(self):
        import torch
        from sc_roformer import SparseRoFormer
        from train import stereo_loss
        net = SparseRoFormer()
        x = torch.randn(2, 16, 12, 256)
        logits, pan = net(x)
        shares = net.shares(logits, pan)
        self.assertEqual(shares.shape, (2, 6, 2, 4, 12, 256))
        self.assertTrue((shares >= 0).all())
        torch.testing.assert_close(shares.sum(1), torch.ones_like(pan))
        loss = stereo_loss((logits, pan), torch.rand_like(logits), torch.rand_like(pan), x)
        loss.backward()
        for param in net.parameters():
            self.assertTrue(torch.isfinite(param.grad).all())
        with torch.no_grad():
            self.assertEqual(net(x[:, :, :7])[0].size(3), 7)
            full = net.eval()(torch.zeros(1, 16, FRAMES, 256))
            self.assertTrue(torch.isfinite(net.shares(*full)).all())

    def test_simultaneous_voice_and_guitar_have_separate_coefficients(self):
        from bleed import metrics
        reference = np.random.default_rng(48).normal(0, .05, (128053, 2, 2)).astype('f')
        candidate = .25*reference[:, 0]+.75*reference[:, 1]
        result = metrics(reference, candidate)
        self.assertAlmostEqual(result['overlapping_voice'], .25, places=5)
        self.assertAlmostEqual(result['overlapping_guitar'], .75, places=5)

    def test_projection_detects_a_known_vocal_copy_including_tail(self):
        from bleed import metrics
        rng = np.random.default_rng(172)
        reference = np.zeros((101333, 2, 2), 'f')
        reference[:, 0] = rng.normal(0, .1, (len(reference), 2))
        reference[:, 1] = rng.normal(0, .01, (len(reference), 2))
        candidate = reference[:, 1]+.125*reference[:, 0]
        result = metrics(reference, candidate)
        self.assertAlmostEqual(result['vocal_projection'], .125, places=6)
        with self.assertRaises(ValueError):
            metrics(reference, candidate[:-1])

    def test_voice_correction_keeps_other_stems_and_guitar_dominant_bins(self):
        import torch
        from model import SpatialNet, VocalNet
        logits = torch.randn(1, 6, 4, 9, 256)
        pan = torch.randn(1, 2, 4, 9, 256)
        old = SpatialNet.shares(logits, pan)
        new = VocalNet.shares(logits, pan)
        self.assertTrue((new >= 0).all() and (new <= 1).all())
        torch.testing.assert_close(new.sum(1), old.sum(1))
        self.assertTrue(torch.equal(new[:, [0, 1, 2, 5]], old[:, [0, 1, 2, 5]]))
        self.assertTrue((new[:, 4] <= old[:, 4]).all())
        keep = old[:, 3] <= old[:, 4]
        self.assertTrue(torch.equal(new[:, 4][keep], old[:, 4][keep]))

    def test_spatial_correction_preserves_mean_mask(self):
        import torch
        from model import SpatialNet
        logits = torch.randn(1, 6, 4, 7, 256)
        pan = torch.randn(1, 2, 4, 7, 256)
        mask = SpatialNet.shares(logits, pan)
        torch.testing.assert_close(mask.mean(2), logits.softmax(1))
        torch.testing.assert_close(mask.sum(1), torch.ones_like(pan))
        self.assertTrue((mask >= 0).all() and (mask <= 1).all())

    def test_stereo_targets_are_channel_specific(self):
        from examples import stereo_projection
        x = np.random.default_rng(71).normal(0, .1, (2, N)).astype('f')
        y = x*np.array([[.75], [.25]], 'f')
        shares = stereo_projection(spectrum(x), y)
        np.testing.assert_allclose(shares[5:-5, ..., 0], .75, atol=.001)
        np.testing.assert_allclose(shares[5:-5, ..., 1], .25, atol=.001)

    def test_stereo_initialization_conservation_and_gradients(self):
        import torch
        from model import ContextNet, StereoNet
        from train import stereo_loss
        prior = ContextNet().eval()
        net = StereoNet(prior.state_dict()).eval()
        x = torch.randn(1, 16, 40, 256)
        logits, correction = net(x)
        torch.testing.assert_close(logits, prior(x), rtol=0, atol=0)
        self.assertFalse(correction.any())
        target = torch.rand_like(correction)
        loss = stereo_loss((logits, correction), torch.rand_like(logits), target, x)
        loss.backward()
        self.assertGreater(net.pan.weight.grad.abs().max().item(), 0)
        mask = net.shares(logits.detach(), torch.randn_like(correction)*8)
        self.assertTrue((mask >= 0).all() and (mask <= 1).all())
        torch.testing.assert_close(mask.sum(1), torch.ones_like(correction))

    def test_reserved_recording_is_rejected_if_used_by_initial_model(self):
        import json
        from compare_masks import evaluate
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder/'manifest.json').write_text(json.dumps(
                dict(pcm='duplicate', training=['duplicate'], teacher='test')))
            with self.assertRaisesRegex(ValueError, 'independent'):
                evaluate(folder, folder)

    def test_power_and_amplitude_training_files(self):
        import json
        from train import dataset
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder/'manifest.json').write_text(json.dumps(
                dict(pcm='audio', windows=2, teacher='test')))
            x = np.zeros((1, 256, 16), dtype='f2')
            amp = np.arange(6, dtype='f2').reshape(1, 1, 1, 6)
            np.savez(folder/'0.npz', x=x, power=amp.astype('f')**2)
            np.savez(folder/'1.npz', x=x, amplitude=amp)
            [(_, targets)], _ = dataset([folder])
            np.testing.assert_array_equal(targets[0], targets[1])
            with self.assertRaisesRegex(ValueError, 'duplicate'):
                dataset([folder, folder])

    def test_context_residual_starts_from_first_network(self):
        import torch
        from model import MaskNet, ContextNet
        from train import distillation_loss
        base = MaskNet().eval()
        larger = ContextNet(base.state_dict()).eval()
        data = torch.randn(1, 16, 17, 256)
        expected = base(data).detach()
        actual = larger(data)
        torch.testing.assert_close(actual, expected, rtol=0, atol=0)
        teacher = torch.rand_like(actual)
        loss = distillation_loss(actual, teacher, balance=True)
        loss.backward()
        self.assertTrue(torch.isfinite(loss))
        self.assertGreater(larger.refine[-1].weight.grad.abs().max().item(), 0)

    def test_silence_is_not_a_training_label(self):
        import torch
        from train import distillation_loss
        output = torch.zeros(2, 6, 4, 4, 256)
        self.assertEqual(distillation_loss(output, output, balance=True).item(), 0.)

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

    def test_stereo_masks_keep_bins_channels_and_nyquist(self):
        import torch
        from model import Separator
        from sc_roformer import SparseRoFormer

        net = SparseRoFormer().eval()
        model = Separator(net)
        x = torch.randn(1, 2, N)*.1
        outputs = []
        hook = net.register_forward_hook(lambda _, args, result: outputs.append(result))
        with torch.no_grad():
            _, actual = model(x)
        hook.remove()
        masks = net.shares(*outputs[0])[0].permute(0, 1, 3, 4, 2)
        masks = masks.reshape(6, 2, FRAMES, 1024).repeat_interleave(2, dim=-1)
        masks = torch.cat((masks, masks[..., -1:]), -1)
        expected = spectrum(x[0].numpy())[None]*masks.numpy()
        planes = actual.reshape(6, 2, 2, 2049, FRAMES).numpy()
        np.testing.assert_allclose(planes[:, :, 0], expected.real.swapaxes(-1, -2), atol=1e-6)
        np.testing.assert_allclose(planes[:, :, 1], expected.imag.swapaxes(-1, -2), atol=1e-6)

    def test_partial_training_set_rejected(self):
        from train import dataset
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            (path/'manifest.json').write_text('{"windows": 4}')
            with self.assertRaisesRegex(ValueError, 'Incomplete'):
                dataset([path])


if __name__ == '__main__':
    unittest.main()
