"""Offline evaluation of guitar extraction. Requires BS-RoFormer 0.3.1.

Use separately supplied research weights, never packaged with the app:
https://huggingface.co/becruily/mel-band-roformer-guitar
https://huggingface.co/dshdaaf/separation-models/tree/main/GUITAR
"""

import argparse
import hashlib
import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
from bs_roformer.mel_band_roformer import MaskEstimator, MelBandRoformer

# Checkpoint digest, width, mask expansion, stereo window in samples.
PROFILES = {
    'guitar': ('83472bbf125774af5282d2e0b86df89eaf2dd45e8a4ec8d68e820ebf3e42a83c', 256, 1, 485100),
    'lead': ('b3c47bca33609ca1ba0bb2d2076410bfd1eb941b051b72afc1f3e24d12b17eef', 384, 2, 132300),
}


def load(profile, weights, device):
    digest, width, expansion, size = PROFILES[profile]
    with weights.open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != digest:
            raise ValueError('Unexpected checkpoint for ' + profile)
        f.seek(0)
        state = torch.load(f, weights_only=True, map_location='cpu')
    model = MelBandRoformer(
        dim=width,
        depth=4,
        stereo=True,
        num_bands=60,
        stft_hop_length=441,
        time_transformer_depth=1,
        freq_transformer_depth=1,
    )
    # BS-RoFormer counts the output projection in the MLP depth.
    model.mask_estimators[0] = MaskEstimator(
        width, model.mask_estimators[0].dim_inputs, 3, mlp_expansion_factor=expansion
    )
    model.load_state_dict(state, strict=True)
    model.to(device).eval()
    model.stft_kwargs['window'] = torch.hann_window(2048, device=device)
    return model, size


def overlap(audio, size, predict, batch):
    hop = size // 2
    padded = np.pad(audio, ((hop, hop + (-len(audio)) % hop), (0, 0)), mode='reflect')
    out = np.zeros_like(padded)
    window = np.hanning(size + 1)[:-1].astype('f')[:, None]
    starts = range(0, len(padded) - size + 1, hop)
    for i in range(0, len(starts), batch):
        offsets = starts[i : i + batch]
        blocks = np.stack([padded[j : j + size].T for j in offsets])
        for j, result in zip(offsets, predict(blocks), strict=True):
            out[j : j + size] += result.T * window
    return out[hop : hop + len(audio)]


@torch.inference_mode()
def separate(source, target, profile, weights):
    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    model, size = load(profile, weights, device)
    data = subprocess.check_output(
        [
            'ffmpeg',
            '-v',
            'error',
            '-nostdin',
            '-i',
            str(source),
            '-map',
            '0:a:0',
            '-ar',
            '44100',
            '-ac',
            '2',
            '-f',
            'f32le',
            '-',
        ]
    )
    audio = np.frombuffer(data, '<f4').reshape(-1, 2)
    if not len(audio):
        raise ValueError('Empty input')

    def predict(blocks):
        with torch.autocast(device, enabled=device == 'cuda'):
            y = model(torch.as_tensor(blocks, device=device))
        return y.reshape(blocks.shape).float().cpu().numpy()

    result = overlap(audio, size, predict, 3 if profile == 'lead' else 1)
    if not np.isfinite(result).all():
        raise ValueError('Invalid signal')
    with target.open('xb') as f:
        sf.write(f, result, 44100, format='WAV', subtype='FLOAT')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('profile', choices=PROFILES)
    parser.add_argument('weights', type=Path)
    parser.add_argument('source', type=Path)
    parser.add_argument('target', type=Path)
    args = parser.parse_args()
    separate(args.source, args.target, args.profile, args.weights)
