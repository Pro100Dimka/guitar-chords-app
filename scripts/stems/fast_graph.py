"""Lower the fixed HTDemucs Fourier convolutions to dense products and overlap-add."""
import numpy as np


def fuse_attention(graph, helper, numpy_helper):
    """Collapse the ten unmasked attention blocks of the pinned model."""
    nodes = list(graph.node)
    src = {y: n for n in nodes for y in n.output}
    out = []
    skip_until = 0
    for i, node in enumerate(nodes):
        if i < skip_until:
            continue
        if node.op_type != "Softmax":
            out.append(node)
            continue
        scores, context, transpose = nodes[i-1], nodes[i+1], nodes[i+2]
        if (scores.op_type, context.op_type, transpose.op_type) != ("MatMul", "MatMul", "Transpose"):
            raise ValueError("Unexpected attention block")
        # Q scaling by 1/sqrt(48) and the three head transposes are
        # internal to MultiHeadAttention. Batch is always one.
        q, k = scores.input
        v = context.input[1]
        raw = [src[src[q].input[0]].input[0], src[k].input[0], src[v].input[0]]
        inputs = []
        for j, inp in enumerate(raw):
            key = f"mha{i}_{j}"
            graph.initializer.append(numpy_helper.from_array(np.int64([1, -1, 384]), key+"_shape"))
            out.append(helper.make_node("Reshape", [inp, key+"_shape"], [key]))
            inputs.append(key)
        out.append(helper.make_node("MultiHeadAttention", inputs, [f"context{i}"],
                                    num_heads=8, domain="com.microsoft"))
        shape = f"contextshape{i}"
        graph.initializer.append(numpy_helper.from_array(np.int64([-1, 8, 48]), shape))
        out.append(helper.make_node("Reshape", [f"context{i}", shape], list(transpose.output)))
        # Skip the replaced product and transpose on the next iterations.
        skip_until = i+3
    needed = {v.name for v in graph.output}
    result = []
    for node in reversed(out):
        if needed.intersection(node.output):
            result.append(node)
            needed.update(node.input)
    del graph.node[:]
    graph.node.extend(reversed(result))
    keep = [tensor for tensor in graph.initializer if tensor.name in needed]
    del graph.initializer[:]
    graph.initializer.extend(keep)


def build(source, target, external_fft=False):
    import onnx
    from onnx import helper, numpy_helper
    model = onnx.load(source)
    graph = model.graph
    nodes = list(graph.node)
    names = {n.name: i for i, n in enumerate(nodes)}
    first = names['/real_istft/Add']
    last = names['/Slice_5']
    result = []

    def constant(name, value):
        graph.initializer.append(numpy_helper.from_array(np.asarray(value), name))
        return name

    def emit(op, inputs, name, **attrs):
        result.append(helper.make_node(op, inputs, [name], name='fast_'+name, **attrs))
        return name

    def reshape(x, shape, name):
        return emit('Reshape', [x, constant(name+'_shape', np.int64(shape))], name)

    def crop(x, start, stop, axes, name):
        return emit('Slice', [x, constant(name+'_start', np.int64(start)),
                              constant(name+'_stop', np.int64(stop)),
                              constant(name+'_axes', np.int64(axes))], name)

    # Fixed 340 frames, 4096-point periodic Hann window, 1024-sample hop.
    # Only full-overlap samples survive the model's two final crops.
    for i, node in enumerate(nodes):
        if i == first:
            frames = emit('Add', list(node.input), 'inverse_frames')
            blocks = reshape(frames, [12, 340, 4, 1024], 'blocks')
            summed = None
            for k in range(4):
                piece = crop(blocks, [3-k, k], [340-k, k+1], [1, 2], f'piece{k}')
                summed = piece if summed is None else emit('Add', [summed, piece], f'overlap{k}')
            flat = reshape(summed, [1, 6, 2, -1], 'flat')
            audio = crop(flat, [512], [512+343980], [3], 'audio')
            # Sum of four squared periodic Hann windows equals 3/2.
            emit('Div', [audio, constant('norm', np.float32(1.5))], nodes[last].output[0])
        if first <= i <= last:
            continue
        if node.name in ('/real_istft/ConvTranspose', '/real_istft/ConvTranspose_1'):
            x, kernel = node.input
            data = emit('Transpose', [x], node.name+'_t', perm=[0, 2, 1])
            basis = reshape(kernel, [2049, 4096], node.name+'_matrix')
            emit('MatMul', [data, basis], node.output[0])
        elif node.name in ('/real_stft/Conv', '/real_stft/Conv_1'):
            x, kernel = node.input
            if node.name == '/real_stft/Conv':
                idx = np.arange(340, dtype='i4')[:, None]*1024+np.arange(4096, dtype='i4')
                framed = emit('Gather', [reshape(x, [2, -1], 'samples'),
                                         constant('indices', idx)], 'framed', axis=1)
                emit('Transpose', [framed], 'framed_t', perm=[0, 2, 1])
            basis = reshape(kernel, [2049, 4096], node.name+'_matrix')
            emit('MatMul', [basis, 'framed_t'], node.output[0])
        else:
            result.append(node)
    del graph.node[:]
    graph.node.extend(result)
    if external_fft:
        del graph.output[:]
        for name, shape in [("/Add_4_output_0", [1, 6, 2, 343980]),
                            ("/real_istft/Reshape_output_0", [12, 2, 2049, 340])]:
            graph.output.append(helper.make_tensor_value_info(name, 1, shape))
    fuse_attention(graph, helper, numpy_helper)
    model.opset_import.append(helper.make_opsetid("com.microsoft", 1))
    onnx.checker.check_model(model)
    onnx.save(model, target)
