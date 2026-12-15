"""Build the offline Android asset from the same portable HTDemucs graph."""
import hashlib
from pathlib import Path
import sys
import os
import tempfile
import urllib.request

from separate import CACHE, MODEL, SHA, TOOLS

sys.path.append(str(TOOLS))
import onnx
from onnx import helper
from fast_graph import build


def split_heads(model):
    # The pinned model has eight independent heads. Keep softmax over all
    # keys, but avoid allocating 8 x 2688 x 2688 scores at once.
    graph = model.graph
    nodes = list(graph.node)
    out = []
    groups = 0
    for i, node in enumerate(nodes):
        if node.op_type != "Softmax":
            if not i or nodes[i-1].op_type != "Softmax":
                out.append(node)
            continue
        scores, context = out.pop(), nodes[i+1]
        if (scores.op_type != "MatMul" or context.op_type != "MatMul"
                or scores.output[0] != node.input[0] or node.output[0] != context.input[0]
                or not any(a.name == 'axis' and a.i == -1 for a in node.attribute)):
            raise ValueError("Unexpected attention shape")
        groups += 1
        prefix = f"head{i}_"
        q, k = scores.input
        for name, value in zip("qkv", (q, k, context.input[1])):
            out.append(helper.make_node("Split", [value],
                       [prefix+name+str(j) for j in range(8)], axis=0))
        parts = []
        for j in range(8):
            def key(name):
                return prefix+name+str(j)
            out.append(helper.make_node("MatMul", [key("q"), key("k")], [key("score")]))
            out.append(helper.make_node("Softmax", [key("score")], [key("weight")], axis=-1))
            out.append(helper.make_node("MatMul", [key("weight"), key("v")], [key("result")]))
            parts.append(key("result"))
        out.append(helper.make_node("Concat", parts, list(context.output), axis=0))
    if groups != 10:
        raise ValueError("Expected ten attention layers")
    del graph.node[:]
    graph.node.extend(out)
    onnx.checker.check_model(model)
    return model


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
        build(source, portable, external_fft=True, portable=True)
        model = split_heads(onnx.load(portable))
        onnx.save(model, portable)
        os.replace(portable, target)


if __name__ == "__main__":
    prepare(Path(sys.argv[1]))
