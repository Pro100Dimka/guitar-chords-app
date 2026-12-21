"""Offline Riley GTP experiment with the FreeTune mobile guitar decoder.

Run with scripts/stems on PYTHONPATH. Export uses the desktop direct_guitar
dependencies plus onnx. Compare needs only numpy, onnxruntime, the Rust
stem_features executable and a mono 16 kHz signed 16-bit little-endian PCM.
An optional JAMS file is read only after both predictions are complete.
"""
import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import time

import numpy as np


def export_model(destination):
    import onnx
    from onnx import TensorProto, helper, numpy_helper
    import torch
    from direct_guitar import load_model

    class Spectrum(torch.nn.Module):
        def __init__(self, source):
            super().__init__()
            self.n = source.n_fft
            self.hop = source.hop
            self.register_buffer("window", source.window)

        def forward(self, audio):
            # ONNX opset 17 represents real and imaginary as a final axis.
            stft = torch.stft(audio, self.n, self.hop, window=self.window,
                              return_complex=False)
            return stft.square().sum(-1).transpose(1, 2)[:, None]

    class Heads(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.net = load_model()
            self.net.spectrogram_extractor = Spectrum(self.net.spectrogram_extractor)

        def forward(self, audio):
            out = self.net(audio)
            return out["frame_output"], out["reg_onset_output"], out["reg_offset_output"]

    with TemporaryDirectory(dir=destination.parent) as folder:
        path = Path(folder) / "raw.onnx"
        torch.onnx.export(Heads().eval(), (torch.zeros(1, 160000),), str(path),
                          dynamo=False, opset_version=17, input_names=["audio"],
                          output_names=["frames", "onsets", "offsets"])
        graph = onnx.load(path)

    # Compress storage only. Keep CPU inference in float32.
    casts = []
    for tensor in graph.graph.initializer:
        if tensor.data_type != TensorProto.FLOAT or np.prod(tensor.dims) <= 256:
            continue
        name = tensor.name
        half = numpy_helper.to_array(tensor).astype(np.float16)
        if np.isfinite(half).all():
            tensor.CopyFrom(numpy_helper.from_array(half, name + "_fp16"))
            casts.append(helper.make_node("Cast", [tensor.name], [name], to=TensorProto.FLOAT))
    nodes = list(graph.graph.node)
    del graph.graph.node[:]
    graph.graph.node.extend(casts + nodes)
    onnx.checker.check_model(graph)
    with destination.open("xb") as stream:
        onnx.save(graph, stream)


def pitch_frames(audio, session):
    """Map 10 s windows with 5 s overlap to mobile time + 88 pitches + 88 attacks."""
    x = np.asarray(audio, dtype=np.float32)
    if x.ndim != 1 or not x.size or not np.isfinite(x).all():
        raise ValueError("Expected finite mono audio")
    frames = np.empty((len(x) // 160, 177), dtype=np.float32)
    frames[:, 0] = np.arange(len(frames), dtype=np.float32) / 100
    x = x * min(0.98 / max(abs(x).max(), 1e-8), 0.1 / max(x.std(), 1e-8))
    padded = np.pad(x, (0, -len(x) % 160000))
    last = len(padded) - 160000
    for start in range(0, last + 1, 80000):
        offset = start // 160
        left = 250 if start else 0
        right = min(1000 if start == last else 750, len(frames) - offset)
        if right <= left:
            break
        heads = session.run(["frames", "onsets"], {"audio": padded[None, start:start + 160000]})
        for col, head in zip((1, 89), heads):
            if head.shape != (1, 1001, 88) or not np.isfinite(head).all():
                raise ValueError("Invalid GTP output")
            frames[offset + left:offset + right, col:col + 88] = head[0, left:right]
    return frames


def compare(args):
    import onnxruntime as ort
    from fretboard import candidates, choose_positions, distinct_attacks
    from observations import observe
    from score_metrics import note_stats

    audio = np.fromfile(args.pcm, "<i2").astype(np.float32) / 32768
    options = ort.SessionOptions()
    options.intra_op_num_threads = 6
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    net = ort.InferenceSession(str(args.model), options, providers=["CPUExecutionProvider"])
    results = {}
    predictions = {}
    for name, predict in (("basic", lambda: observe(args.native, "pitch", audio)),
                          ("gtp", lambda: pitch_frames(audio, net))):
        start = time.perf_counter()
        frames = predict()
        elapsed = time.perf_counter() - start
        events = candidates(audio, frames)
        notes = choose_positions(events, frames)[2] if events else []
        attacks = distinct_attacks(notes, audio, frames) if notes else []
        predictions[name] = sorted((n["start"], n["end"], n["midi"]) for n in attacks)
        results[name] = {"pitch_seconds": elapsed, "notes": len(predictions[name])}
    if args.jams:
        annotations = json.loads(args.jams.read_bytes())["annotations"]
        truth = sorted((n["time"], n["time"] + n["duration"], round(n["value"]))
                       for a in annotations if a["namespace"] == "note_midi" for n in a["data"])
        if not truth:
            raise ValueError("No note_midi reference")
        for name, notes in predictions.items():
            results[name].update(note_stats(truth, notes))
    print(json.dumps(results, default=float))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("export").add_argument("destination", type=Path)
    benchmark = commands.add_parser("compare")
    for field in ("model", "native", "pcm"):
        benchmark.add_argument(field, type=Path)
    benchmark.add_argument("--jams", type=Path)
    args = parser.parse_args()
    if args.command == "export":
        export_model(args.destination)
    else:
        compare(args)
