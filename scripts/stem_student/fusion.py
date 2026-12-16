"""Interpolate related checkpoints once, outside of the mobile graph."""
import argparse
import json
from pathlib import Path

import torch
from model import ContextNet, VocalNet, export


def fuse(parent, child, dest):
    meta, newer = [json.loads((p/'manifest.json').read_text()) for p in (parent, child)]
    if (meta['teacher'] != newer['teacher'] or meta['architecture'] != 'ContextNet'
            or newer['architecture'] != 'StereoNet'
            or not set(meta['training']).issubset(newer['training'])):
        raise ValueError('Expected related ContextNet and StereoNet checkpoints')
    old = torch.load(parent/'student.pt', weights_only=True, map_location='cpu')
    ContextNet().load_state_dict(old)
    state = torch.load(child/'student.pt', weights_only=True, map_location='cpu')
    # The two new output projections were zero in the starting model.
    # Their internal layers have no counterpart in the parent.
    for key, value in state.items():
        if key in old and value.is_floating_point():
            value.lerp_(old[key], .5)
        elif key.startswith(('phrase.2.', 'pan.')):
            value.mul_(.5)
    net = VocalNet()
    net.load_state_dict(state)
    dest.mkdir(parents=True, exist_ok=False)
    torch.save(state, dest/'student.pt')
    export(net, dest/'student.onnx')
    newer.update(architecture='VocalNet', fusion='midpoint', parent_steps=meta['steps'])
    (dest/'manifest.json').write_text(json.dumps(newer, indent=2))


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    for key in ('parent', 'child', 'dest'):
        cli.add_argument(key, type=Path)
    fuse(**vars(cli.parse_args()))
