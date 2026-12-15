"""Build the shared offline Android and iOS HTDemucs asset."""
import hashlib
import json
from pathlib import Path
import sys
import os
import tempfile
import urllib.request

from separate import CACHE, MODEL, SHA, TOOLS

sys.path.append(str(TOOLS))
from fast_graph import build


def fuse_spectrum_padding(model):
    """Write the zero-padded spectrum straight into the mapped Android output."""
    import numpy as np
    from onnx import helper, numpy_helper
    from fast_graph import prune

    graph = model.graph
    producers = {y: node for node in graph.node for y in node.output}
    output = graph.output[1].name
    reshape = producers[output]
    time_pad = producers[reshape.input[0]]
    freq_pad = producers[time_pad.input[0]]
    if (reshape.name != "/real_istft/Reshape" or
            [n.name for n in (freq_pad, time_pad)] != ["/Pad_1", "/Pad_2"] or
            any(n.op_type != "Pad" or any(n.input[2:]) or
                any(a.name == "mode" and a.s != b"constant" for a in n.attribute)
                for n in (freq_pad, time_pad))):
        raise ValueError("Unexpected HTDemucs spectrum padding")

    # The pinned decoder emits [1,6,2,2,2048,336]. Only the two trailing
    # axes are padded. Fold the source/channel dimensions before padding so
    # neither the intermediate Nyquist pad nor a final reshape needs a copy.
    graph.initializer.extend([
        numpy_helper.from_array(np.int64([12, 2, 2048, 336]), "raw_spectrum_shape"),
        numpy_helper.from_array(np.int64([0, 0, 0, 2, 0, 0, 1, 2]), "spectrum_pads"),
    ])
    graph.node.remove(reshape)
    graph.node.extend([
        helper.make_node("Reshape", [freq_pad.input[0], "raw_spectrum_shape"], ["raw_spectrum"]),
        helper.make_node("Pad", ["raw_spectrum", "spectrum_pads"], [output]),
    ])
    prune(graph)
    return model


def tile_frequency_layers(graph):
    """Bound the DConv working set without cutting the 336-frame time axis."""
    from copy import deepcopy
    from onnx import helper

    # The pinned graph folds frequency into the batch axis at these four
    # layers. Every normalization and convolution is independent per row.
    for layer, count in (("encoder.0", 8), ("decoder.3", 8),
                         ("encoder.1", 4), ("decoder.2", 4)):
        prefix = "/" + layer + "/dconv/"
        nodes = list(graph.node)
        indexes = [i for i, n in enumerate(nodes) if n.name.startswith(prefix)]
        if len(indexes) != 66 or indexes[-1] - indexes[0] != 65:
            raise ValueError("Unexpected HTDemucs DConv layout")
        start, stop = indexes[0], indexes[-1] + 1
        block = nodes[start:stop]
        source = block[0].input[0]
        target = block[-1].output[0]
        if source != "/" + layer + "/Reshape_output_0" or block[-1].name != prefix + "Add_1":
            raise ValueError("Unexpected HTDemucs frequency axis")
        chunks = [prefix + "batch" + str(i) for i in range(count)]
        tiled = [helper.make_node("Split", [source], chunks, axis=0)]
        outputs = []
        for i, chunk in enumerate(chunks):
            mapping = {source: chunk}
            suffix = "_batch" + str(i)
            for node in block:
                if node.op_type == "Constant":
                    if i == 0:
                        tiled.append(node)
                    continue
                clone = deepcopy(node)
                clone.name += suffix
                for j, name in enumerate(node.input):
                    clone.input[j] = mapping.get(name, name)
                for j, name in enumerate(node.output):
                    clone.output[j] = mapping[name] = name + suffix
                tiled.append(clone)
            outputs.append(mapping[target])
        tiled.append(helper.make_node("Concat", outputs, [target], axis=0))
        del graph.node[:]
        graph.node.extend(nodes[:start] + tiled + nodes[stop:])


def fold_decoder_crops(graph):
    """Apply fixed decoder margins inside ConvTranspose, before allocation."""
    from fast_graph import prune

    nodes = {n.name: n for n in graph.node}
    for branch in ("decoder", "tdecoder"):
        for i in range(4):
            prefix = f"/{branch}.{i}/"
            conv = nodes[prefix + "conv_tr/ConvTranspose"]
            crop = nodes[prefix + "Slice"]
            pads = next(a for a in conv.attribute if a.name == "pads")
            if crop.input[0] != conv.output[0] or any(pads.ints):
                raise ValueError("Unexpected decoder crop")
            # Temporal lengths before strided encoding were 343980, 85995,
            # 21499, 5375. The three odd lengths each lose one extra sample.
            pads.ints[:] = [2, 0, 2, 0] if branch == "decoder" else [2, 3 if i < 3 else 2]
            conv.output[0] = crop.output[0]
            graph.node.remove(crop)
    prune(graph)


def bound_workspace(graph):
    """Shorten CPU buffer lifetimes without changing the fixed host window."""
    from onnx import helper, TensorProto
    from fast_graph import prune

    # With all extents static ORT reserves matching encoder tensors for reuse
    # far into the decoder. Defer their sizing until Run so local scratch can
    # be recycled immediately. Both hosts still supply [1, 2, 343980].
    mix, = graph.input
    dims = mix.type.tensor_type.shape.dim
    if mix.name != "mix" or [d.dim_value for d in dims] != [1, 2, 343980]:
        raise ValueError("Unexpected HTDemucs input")
    producers = {y: node for node in graph.node for y in node.output}
    raw = producers["raw_spectrum"]
    split = producers[raw.input[0]]
    if raw.op_type != "Reshape" or split.name != "/Reshape_4" or split.input[0] != "/Add_3_output_0":
        raise ValueError("Unexpected spectrum layout")
    # ORT 1.24 cannot fuse these consecutive reshapes with a dynamic shape
    # input. Both reshape contiguous samples without reordering them.
    raw.input[0] = split.input[0]
    prune(graph)
    dims[1].dim_param = "dim1"
    dims[2].dim_param = "dim2"
    # Keep the transformer boundaries static. Otherwise ORT changes its
    # MatMul/Add fusion, introducing rounding differences in both outputs.
    for layer, shape in (("encoder", [1, 384, 8, 336]), ("tencoder", [1, 384, 1344])):
        name = f"/{layer}.3/Mul_2_output_0"
        if name not in producers:
            raise ValueError("Missing HTDemucs transformer input")
        graph.value_info.append(helper.make_tensor_value_info(name, TensorProto.FLOAT, shape))


def beat_attention(model):
    """Pack [batch, heads, time, width] into the ORT CPU attention kernel."""
    import numpy as np
    from onnx import helper, numpy_helper
    from fast_graph import prune
    graph = model.graph
    nodes = list(graph.node)
    source = {y: n for n in nodes for y in n.output}
    widths = {v.name: v.dims[0] for v in graph.initializer if v.name.endswith("to_gates.bias")}
    new = []
    count = 0
    for i, node in enumerate(nodes):
        if node.op_type != "Softmax":
            if not i or nodes[i-1].op_type != "Softmax":
                new.append(node)
            continue
        product, context = new.pop(), nodes[i+1]
        q, k = [source[x] for x in product.input]
        transpose = source[k.input[0]]
        if (product.op_type, context.op_type, q.op_type, k.op_type, transpose.op_type) != (
                "MatMul", "MatMul", "Mul", "Mul", "Transpose"):
            raise ValueError("Unexpected Beat This attention")
        # Both input scale factors are internal to MultiHeadAttention.
        key = node.name.split("/attend/")[0].strip("/").replace("/", ".")
        heads = widths[key.replace("blocks.blocks.", "blocks.")+".to_gates.bias"]
        prefix = f"beat_{count}_"
        count += 1
        shape = prefix+"flat"
        graph.initializer.append(numpy_helper.from_array(np.int64([0, 0, -1]), shape))
        packed = []
        for name, x in zip("qkv", (q.input[0], transpose.input[0], context.input[1])):
            y = prefix+name
            new.append(helper.make_node("Transpose", [x], [y], perm=[0, 2, 1, 3]))
            new.append(helper.make_node("Reshape", [y, shape], [y+"3"]))
            packed.append(y+"3")
        new.append(helper.make_node("Shape", [prefix+"q"], [prefix+"shape"]))
        new.append(helper.make_node("MultiHeadAttention", packed, [prefix+"out"],
                                    domain="com.microsoft", num_heads=heads))
        new.append(helper.make_node("Reshape", [prefix+"out", prefix+"shape"], [prefix+"4"]))
        new.append(helper.make_node("Transpose", [prefix+"4"], list(context.output), perm=[0, 2, 1, 3]))
    if count != 12:
        raise ValueError("Unexpected Beat This layer count")
    del graph.node[:]
    graph.node.extend(new)
    model.opset_import.append(helper.make_opsetid("com.microsoft", 1))
    prune(graph)
    return model


def prepare(target, *, parity=False):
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
        build(source, portable, external_fft=True, parity=parity)
        import onnx
        model = fuse_spectrum_padding(onnx.load(portable))
        tile_frequency_layers(model.graph)
        fold_decoder_crops(model.graph)
        bound_workspace(model.graph)
        onnx.checker.check_model(model)
        onnx.save(model, portable)
        os.replace(portable, target)


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("target", type=Path)
    parser.add_argument("beats", type=Path, nargs="?")
    parser.add_argument("--parity", action="store_true")
    args = parser.parse_args()
    prepare(args.target, parity=args.parity)
    if args.beats:
        meta = json.loads(args.beats.read_text(encoding="utf8"))
        target = args.target.with_name("beat.onnx")
        with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
            source = Path(tmp)/"beat.onnx"
            urllib.request.urlretrieve(meta["onnx_source"], source)
            if hashlib.sha256(source.read_bytes()).hexdigest() != meta["onnx_sha256"]:
                raise ValueError("Incorrect Beat This weights")
            import onnx
            model = beat_attention(onnx.load(source))
            onnx.checker.check_model(model)
            onnx.save(model, source)
            os.replace(source, target)
