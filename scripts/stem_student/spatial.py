"""Export the differential-only stereo head using the same trained parameters."""
import argparse
import json
from pathlib import Path
import shutil
import torch

from model import SpatialNet, VocalNet, export


def convert(source, dest, voice=False):
    meta = json.loads((source/'manifest.json').read_text())
    if meta['architecture'] != 'StereoNet':
        raise ValueError('Expected a trained StereoNet')
    model = VocalNet() if voice else SpatialNet()
    model.load_state_dict(torch.load(source/'student.pt', weights_only=True, map_location='cpu'))
    dest.mkdir(parents=True, exist_ok=False)
    shutil.copyfile(source/'student.pt', dest/'student.pt')
    export(model, dest/'student.onnx')
    meta['architecture'] = type(model).__name__
    (dest/'manifest.json').write_text(json.dumps(meta, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('dest', type=Path)
    parser.add_argument('--voice', action='store_true')
    args = parser.parse_args()
    convert(args.source, args.dest, args.voice)
