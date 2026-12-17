"""Produce per-track GTP onset/pitch/offset JSON for trace_guitar_stages.py.
Pass a 16 kHz FreeTune benchmark NPZ, Riley guitar-fl.pth and an output path.
Optional --pilot selects fine-tuned weights from gtp_pilot.py.
"""
import argparse
import json
from pathlib import Path
import time

import numpy as np

from gtp_pilot import load_riley


def deframe(windows, samples):
    """Join the central 5 seconds, retaining both edges of the recording."""
    parts = [x[250 if i else 0:750 if i+1 < len(windows) else 1000]
             for i, x in enumerate(windows)]
    return np.concatenate(parts)[:samples//160]


def predict(model, audio, device, deadline):
    import torch
    from gtp.stage1.postprocess import RegressionPostProcessor

    if audio.ndim != 1 or not audio.size:
        raise ValueError('Expected nonempty mono input')
    padded = np.pad(np.asarray(audio, dtype=np.float32), (0, -len(audio) % 160000))
    segments = torch.from_numpy(padded).unfold(0, 160000, 80000)
    parts = {}
    with torch.inference_mode():
        for pair in segments.split(2):
            if time.monotonic() >= deadline:
                raise TimeoutError('GTP song budget exceeded')
            for key, output in model(pair.contiguous().to(device)).items():
                parts.setdefault(key, []).extend(output.cpu().numpy())
    features = {k: deframe(v, len(audio)) for k, v in parts.items()}
    notes, _ = RegressionPostProcessor(100, 88).output_dict_to_note_events(features)
    return [[float(n['onset_time']), int(n['midi_note']), float(n['offset_time'])]
            for n in notes if n['onset_time'] < len(audio)/16000]


if __name__ == '__main__':
    import torch

    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('audio', 'weights', 'output'):
        parser.add_argument(name, type=Path)
    parser.add_argument('--pilot', type=Path)
    parser.add_argument('--review-ringing', action='store_true',
                        help='Experimental phase review of repeated pitches')
    parser.add_argument('--expand-peaks', action='store_true',
                        help='Experimental expansion for strongly compressed audio')
    args = parser.parse_args()
    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    model = load_riley(args.weights)
    if args.pilot:
        model.load_state_dict(torch.load(args.pilot, map_location='cpu', weights_only=True)['model'])
    model.to(device).eval()
    deadline = time.monotonic()+115
    with np.load(args.audio) as data:
        tracks = []
        for y in data['guitars']:
            signal = y
            if args.expand_peaks:
                from gtp_expand import expand
                signal = expand(y)
            notes = predict(model, signal, device, deadline)
            if args.review_ringing:
                from gtp_ringing import review
                notes, _ = review(y, notes)
            tracks.append(notes)
    with args.output.open('x', encoding='utf8') as out:
        json.dump(tracks, out, allow_nan=False)
