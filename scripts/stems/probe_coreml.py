"""Offline Core ML compatibility experiment for full HTDemucs. No app asset changes."""
from pathlib import Path
import hashlib
import plistlib
import tempfile

from android_graph import fold_decoder_crops, fuse_spectrum_padding
from fast_graph import build, prune
from separate import CACHE, SHA


def static_model(folder):
    import onnx
    import onnxruntime as ort
    import numpy as np

    source = CACHE / "six.onnx"
    if hashlib.sha256(source.read_bytes()).hexdigest() != SHA:
        raise ValueError("Unexpected HTDemucs model")
    raw = folder / "raw.onnx"
    build(source, raw, external_fft=True, portable=True, parity=True)
    model = fuse_spectrum_padding(onnx.load(raw))
    fold_decoder_crops(model.graph)
    # Constant folding makes padding lengths and reshape parameters visible
    # to the provider. Avoid CPU-specific fusions in the exported graph.
    opts = ort.SessionOptions()
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    opts.optimized_model_filepath = str(folder / "folded.onnx")
    ort.InferenceSession(model.SerializeToString(), opts, providers=["CPUExecutionProvider"])
    model = onnx.load(opts.optimized_model_filepath)
    graph = model.graph
    # The odd lengths in the waveform encoder need one extra trailing zero.
    nodes = {n.name: n for n in graph.node}
    constants = {v.name: v for v in graph.initializer}
    for i in range(1, 4):
        prefix = f"/tencoder.{i}/"
        pad, conv = nodes[prefix+"Pad"], nodes[prefix+"conv/Conv"]
        pads = next(a.ints for a in conv.attribute if a.name == "pads")
        spec = constants[pad.input[1]]
        if (conv.input[0] != pad.output[0] or list(pads) != [2, 2] or any(pad.input[2:])
                or any(a.name == "mode" and a.s != b"constant" for a in pad.attribute)
                or not np.array_equal(onnx.numpy_helper.to_array(spec), [0, 0, 0, 0, 0, 1])):
            raise ValueError("Unexpected temporal padding")
        conv.input[0] = pad.input[0]
        pads[1] += 1
    prune(graph)
    return onnx.shape_inference.infer_shapes(model)


def prepare(target):
    """Split only at the input spectrum and the final zero padding."""
    import onnx

    if target.exists():
        raise FileExistsError(target)
    with tempfile.TemporaryDirectory() as tmp:
        model = static_model(Path(tmp))
    spectrum = "/Reshape_2_output_0"
    wave, padded = (v.name for v in model.graph.output)
    extractor = onnx.utils.Extractor(model)
    parts = [
        ("frontend", ["mix"], [spectrum]),
        ("network", ["mix", spectrum], [wave, "raw_spectrum"]),
        ("padding", ["raw_spectrum"], [padded]),
    ]
    graphs = []
    for name, inputs, outputs in parts:
        sub = extractor.extract_model(inputs, outputs)
        onnx.checker.check_model(sub)
        graphs.append((name, sub))
    if sum(len(sub.graph.node) for _, sub in graphs) != len(model.graph.node):
        raise ValueError("The partition must account for each operation exactly once")
    target.mkdir(parents=True, exist_ok=False)
    checksums = {}
    for name, sub in graphs:
        path = target / (name+".onnx")
        onnx.save(sub, path)
        checksums[path.name] = hashlib.sha256(path.read_bytes()).hexdigest()
    (target / "probe.plist").write_bytes(plistlib.dumps(checksums))


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path)
    prepare(parser.parse_args().target)
