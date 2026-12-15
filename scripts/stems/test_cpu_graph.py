"""Compare real CPU inference paths using full stereo windows. No downloads."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys

import numpy as np

from separate import (CACHE, N, SHA, TOOLS, CpuNetwork, add_spectrum,
                      decode, digest, library, optimized)


def check(paths):
    import onnxruntime as ort
    sys.path.append(str(TOOLS))
    import onnx

    source = CACHE / "six.onnx"
    assert digest(source) == SHA
    graph = optimized(source, external_fft=True, portable=True)
    assert graph != source
    assert not any(node.domain for node in onnx.load(graph).graph.node)
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 10
    opts.enable_mem_pattern = False
    reference = ort.InferenceSession(str(optimized(source, True)), opts,
                                     providers=["CPUExecutionProvider"])
    target = CpuNetwork(graph)
    lib = library()
    previous = None
    with ThreadPoolExecutor(4) as pool:
        for path in paths:
            audio = decode(path)
            start = max(0, (len(audio)-N)//2)
            window = audio[start:start+N]
            x = np.zeros((1, 2, N), "f")
            x[0, :, :len(window)] = window.T
            outputs = target.run(None, {"mix": x})
            if previous is not None:
                assert all(not np.shares_memory(a, b) for a, b in zip(previous, outputs))
            previous = outputs
            expected = reference.run(None, {"mix": x})
            for pair in [expected, outputs]:
                add_spectrum(*pair, pool, lib)
            y, ref = outputs[0], expected[0]
            error = np.linalg.norm(y-ref)/max(np.linalg.norm(ref), 1e-10)
            print(path.name, "relative RMS error", error)
            assert error < 1e-3


if __name__ == "__main__":
    if len(sys.argv) < 3:
        raise SystemExit("test_cpu_graph.py recording1 recording2 [...]")
    check([Path(p) for p in sys.argv[1:]])
