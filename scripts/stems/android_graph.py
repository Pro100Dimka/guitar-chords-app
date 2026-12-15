"""Build the offline Android asset from the same portable HTDemucs graph."""
import hashlib
from pathlib import Path
import sys
import os
import tempfile
import urllib.request

from separate import CACHE, MODEL, SHA, TOOLS

sys.path.append(str(TOOLS))
from fast_graph import build


def prepare(target):
    target.parent.mkdir(parents=True, exist_ok=True)
    CACHE.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        source = CACHE / "six.onnx"
        if not source.is_file():
            source = Path(tmp)/"source.onnx"
            urllib.request.urlretrieve(MODEL, source)
        if hashlib.sha256(source.read_bytes()).hexdigest() != SHA:
            raise ValueError("Incorrect HTDemucs weights")
        portable = Path(tmp)/"portable.onnx"
        # ORT's CPU MultiHeadAttention handles all heads in a single kernel.
        build(source, portable, external_fft=True)
        os.replace(portable, target)


if __name__ == "__main__":
    prepare(Path(sys.argv[1]))
