"""Offline benchmark for Klangio's ISMIR 2025 strumming checkpoint.

Checkpoint and architecture: github.com/Klangio/guitar-strumming-transcription
Apache-2.0, Klangio GmbH. Optionally decode joint chord and strum activations.
Pass a FreeTune benchmark NPZ containing 'guitars' (tracks x samples, 16 kHz).
The model receives audio only. Output is a 100 Hz activation array per track.
"""
import argparse
import hashlib
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F


SHA256 = '80297850d7d2150093d5ae2bcb090466566ad24fa835a5c1e67f16ca38a3ea44'


def detector(checkpoint, device='cpu', *, chords=False):
    with checkpoint.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != SHA256:
            raise ValueError('Unexpected strumming checkpoint')
    state = torch.load(checkpoint, map_location='cpu', weights_only=True)['state_dict']

    def branch(prefix):
        net = {k.removeprefix(prefix): v.to(device) for k, v in state.items()
               if k.startswith(prefix)}
        recurrent = torch.nn.GRU(768, 256, 2, batch_first=True, bidirectional=True)
        recurrent.load_state_dict({k[4:]: v for k, v in net.items() if k.startswith('gru.')})
        return net, recurrent.to(device).eval()

    stroke = branch('model.reg_strums_model.')
    if chords:
        harmony = branch('model.chords_model.')
        joint = torch.nn.GRU(27, 256, batch_first=True, bidirectional=True)
        joint.load_state_dict({k.removeprefix('model.chords_gru.'): v for k, v in state.items()
                               if k.startswith('model.chords_gru.')})
        joint.to(device).eval()
    state = {k: v.to(device) for k, v in state.items()
             if k.startswith(('model.bn0.', 'model.logmel_extractor.melW', 'model.chords_fc.'))}
    window = torch.hann_window(2048, device=device)

    def norm(x, prefix, weights):
        # The source passes 0.01 positionally to BatchNorm2d (eps), but
        # by keyword as momentum to BatchNorm1d (default eps).
        return F.batch_norm(x, weights[prefix+'running_mean'], weights[prefix+'running_var'],
                            weights[prefix+'weight'], weights[prefix+'bias'],
                            eps=1e-5 if prefix == 'bn5.' else .01)

    def classify(x, net, recurrent):
        for level in range(1, 5):
            prefix = f'conv_block{level}.'
            for k in (1, 2):
                x = F.conv2d(x, net[prefix+f'conv{k}.weight'], padding=1)
                x = norm(x, prefix+f'bn{k}.', net).relu_()
            x = F.avg_pool2d(x, (1, 2))
        x = F.linear(x.transpose(1, 2).flatten(2), net['fc5.weight'])
        x = norm(x.transpose(1, 2), 'bn5.', net).relu_().transpose(1, 2)
        x, _ = recurrent(x)
        return F.linear(x, net['fc.weight'], net['fc.bias']).sigmoid()

    @torch.inference_mode()
    def predict(samples):
        if samples.ndim != 1 or not samples.size:
            raise ValueError('Expected a nonempty mono track')
        length = 160000
        audio = torch.as_tensor(samples, dtype=torch.float32, device=device)
        audio = F.pad(audio, (0, -len(audio) % length))
        windows = audio.unfold(0, length, length//2)
        segments = []
        for i, block in enumerate(windows):
            z = torch.stft(block, 2048, 160, window=window, return_complex=True)
            mel = z.abs().square().T @ state['model.logmel_extractor.melW']
            log = 10*torch.log10(mel.clamp_min(1e-10))
            x = norm(log.T[None], 'model.bn0.', state).transpose(1, 2).unsqueeze(1)
            x = x.contiguous(memory_format=torch.channels_last)
            scores = classify(x, *stroke)
            if chords:
                combined, _ = joint(torch.cat((classify(x, *harmony), scores), dim=2))
                chord = F.linear(combined, state['model.chords_fc.weight'],
                                 state['model.chords_fc.bias']).sigmoid()
                scores = torch.cat((scores, chord), dim=2)
            # Keep central predictions across overlapping 10 s windows.
            segments.append(scores[0, 250 if i else 0:750 if i+1 < len(windows) else 1000])
        return torch.cat(segments)[:(len(samples)+159)//160].cpu().numpy()

    return predict


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('checkpoint', type=Path)
    parser.add_argument('audio', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    model = detector(args.checkpoint)
    with np.load(args.audio) as source:
        np.save(args.output, np.stack([model(track) for track in source['guitars']]))
