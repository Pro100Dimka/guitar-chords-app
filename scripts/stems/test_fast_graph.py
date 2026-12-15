import unittest

import numpy as np

from fast_graph import parity_basis


class FourierParityTest(unittest.TestCase):
    def test_reconstructs_both_channels_including_dc_and_nyquist(self):
        rng = np.random.default_rng(231)
        samples = rng.standard_normal((2, 2048, 3), dtype=np.float32)
        for odd in (False, True):
            low = rng.standard_normal((1025, 2048), dtype=np.float32)
            signs = np.tile([1, -1] if odd else [-1, 1], 1024).astype("f")
            low[-1, signs < 0] = 0
            weights = np.concatenate((low, low[-2::-1] * signs))
            pairs = np.stack((samples[:, ::2], samples[:, 1::2]), axis=1)
            parts = parity_basis(weights, odd) @ pairs
            a, b = parts[:, 0], parts[:, 1]
            upper = (a - b if odd else b - a)[:, -2::-1]
            actual = np.concatenate((a + b, upper), axis=1)
            np.testing.assert_allclose(actual, weights @ samples, atol=2e-4, rtol=1e-5)
            weights[0, 1] += 1
            with self.assertRaises(ValueError):
                parity_basis(weights, odd)

    def test_android_spectrum_padding_matches_two_stage_layout(self):
        from android_graph import fuse_spectrum_padding
        try:
            from onnx import TensorProto, helper, numpy_helper
        except ImportError:
            self.skipTest("requires Android graph build dependencies")

        def value(name, shape):
            return helper.make_tensor_value_info(name, TensorProto.FLOAT, shape)

        raw = [1, 6, 2, 2, 2048, 336]
        shape = [12, 2, 2049, 340]
        graph = helper.make_graph([
            helper.make_node('Pad', ['data', 'freq'], ['one'], name='/Pad_1'),
            helper.make_node('Pad', ['one', 'time'], ['two'], name='/Pad_2'),
            helper.make_node('Reshape', ['two', 'out_shape'], ['out'], name='/real_istft/Reshape'),
        ], 'spectrum', [value('data', raw)], [value('data', raw), value('out', shape)], [
            numpy_helper.from_array(np.int64([0]*10+[1, 0]), 'freq'),
            numpy_helper.from_array(np.int64([0]*5+[2]+[0]*5+[2]), 'time'),
            numpy_helper.from_array(np.int64(shape), 'out_shape'),
        ])
        optimized = fuse_spectrum_padding(helper.make_model(graph)).graph
        self.assertEqual([n.op_type for n in optimized.node], ['Reshape', 'Pad'])
        params = {v.name: numpy_helper.to_array(v) for v in optimized.initializer}
        output_shape = params[optimized.node[0].input[1]]
        pads = params[optimized.node[1].input[1]].reshape(2, -1).T
        np.testing.assert_array_equal(output_shape, [12, 2, 2048, 336])
        np.testing.assert_array_equal(pads, [[0, 0], [0, 0], [0, 1], [2, 2]])

    def test_mobile_separator_preserves_both_outputs(self):
        import hashlib
        import tempfile
        from pathlib import Path
        from android_graph import bound_workspace, fold_decoder_crops, fuse_spectrum_padding, tile_frequency_layers
        from fast_graph import build
        from separate import CACHE, N, SHA

        source = CACHE / "six.onnx"
        if not source.is_file():
            self.skipTest("requires cached HTDemucs weights")
        try:
            import onnx
            import onnxruntime as ort
        except ImportError:
            self.skipTest("requires ONNX and ONNX Runtime")
        self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), SHA)
        audio = np.random.default_rng(87).standard_normal((1, 2, N), dtype=np.float32)
        audio[:, :, -1024:] = 0
        audio[0, 1, -1025] = 1

        def fingerprints(model, arena=False, pattern=False):
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = 4
            opts.enable_cpu_mem_arena = arena
            opts.enable_mem_pattern = pattern
            session = ort.InferenceSession(model.SerializeToString(), opts,
                                           providers=["CPUExecutionProvider"])
            # ORT records the allocation pattern on the first window and
            # reuses it on the second. Change the input to expose stale buffers.
            digests = []
            for block in (audio, -audio):
                outputs = session.run(None, {"mix": block})
                self.assertEqual(len(outputs), 2)
                digests.extend((y.shape, hashlib.sha256(y).digest()) for y in outputs)
                del outputs
            return digests

        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "separator.onnx"
            build(source, path, external_fft=True, parity=True)
            model = fuse_spectrum_padding(onnx.load(path))
            expected = fingerprints(model)
            tile_frequency_layers(model.graph)
            fold_decoder_crops(model.graph)
            bound_workspace(model.graph)
            onnx.checker.check_model(model)
            for arena in (False, True):
                with self.subTest(arena=arena):
                    self.assertEqual(fingerprints(model, arena, not arena), expected)
