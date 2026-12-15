"""Lower the fixed HTDemucs Fourier convolutions to dense products and overlap-add."""
import numpy as np


def build(source, target):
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
    onnx.checker.check_model(model)
    onnx.save(model, target)
