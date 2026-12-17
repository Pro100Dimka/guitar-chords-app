"""Compare predicted power shares on full reserved songs, before synthesis."""
import argparse
import json
from pathlib import Path

import torch

from model import ContextNet, MaskNet, SpatialNet, StereoNet, VocalNet
from sc_roformer import SparseRoFormer
from train import dataset


@torch.inference_mode()
def evaluate(checkpoint, root):
    meta = json.loads((checkpoint/'manifest.json').read_text())
    info = json.loads((root/'manifest.json').read_text())
    if info['pcm'] in meta['training'] or info['teacher'] != meta['teacher']:
        raise ValueError('Expected independent recording and same teacher')
    net = {'MaskNet': MaskNet, 'ContextNet': ContextNet, 'SparseRoFormer': SparseRoFormer,
           'StereoNet': StereoNet, 'SpatialNet': SpatialNet,
           'VocalNet': VocalNet}[meta.get('architecture', 'MaskNet')]()
    net.load_state_dict(torch.load(checkpoint/'student.pt', weights_only=True, map_location='cpu'))
    net.eval()
    [(x, y)], _ = dataset([root])
    stats = torch.zeros((2, 6), dtype=torch.float64)
    # Feed neighboring frames for context but count every cached frame only once.
    for start in range(0, len(x), 256):
        left, end = max(0, start-48), min(start+256, len(x))
        inputs = torch.from_numpy(x[left:end+48]).float().permute(2, 0, 1)[None]
        output = net(inputs)
        if isinstance(output, tuple):
            balance = inputs[:, 4:8].clamp(-1., 1.)
            channel_weight = torch.stack((1+balance, 1-balance), 1)*.5
            masks = (net.shares(*output)*channel_weight[:, None]).sum(2)
        else:
            masks = output.softmax(1)
        pred = masks[0, :, :, start-left:end-left]
        ref = torch.from_numpy(y[start:end]).float().permute(3, 2, 0, 1)
        pred = pred*ref.sum(0)
        stats[0] += (pred-ref).abs().sum((1, 2, 3), dtype=torch.float64)
        stats[1] += (pred+ref).sum((1, 2, 3), dtype=torch.float64)
    error = stats[0]/stats[1].clamp_min(1e-12)
    return dict(checkpoint=checkpoint.name, pcm=info['pcm'], frames=len(x),
                weighted_error=dict(zip(info['sources'], error.tolist())))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('recording', type=Path)
    parser.add_argument('models', nargs='+', type=Path)
    args = parser.parse_args()
    print(json.dumps([evaluate(path, args.recording) for path in args.models],
                     indent=2, allow_nan=False))
