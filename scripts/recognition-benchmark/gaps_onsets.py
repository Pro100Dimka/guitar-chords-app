"""Pitch-specific onset inference for the GAPS paper checkpoint (not TART).
https://huggingface.co/xavriley/midi-transcription-models/blob/main/guitar-gaps-paper-version-12200_iterations.pth
Architecture after Kong et al., piano_transcription_inference. NumPy 2, torch 2.8.
"""
import hashlib
from pathlib import Path
import sys

import numpy as np
import torch
import torch.nn.functional as F


def detector(path, device='cpu'):
    with path.open('rb') as f:
        if hashlib.file_digest(f, 'sha256').hexdigest() != '94a7c936ec9fde83686d29007dc256274384e832739cadece39e92cee3b69a7e':
            raise ValueError('Unexpected GAPS weights')
    # The verified checkpoint includes the training sampler's NumPy arrays.
    with torch.serialization.safe_globals([
        (np._core.multiarray._reconstruct, 'numpy.core.multiarray._reconstruct'),
        np.ndarray, np.dtype, np.dtypes.Float32DType, np.dtypes.Float64DType, np.dtypes.Int64DType
    ]):
        w = torch.load(path, map_location='cpu', weights_only=True)['model']
    w = {k: v.to(device) for k, v in w.items()}
    window = torch.hann_window(2048, device=device)

    def gru(prefix, size, depth):
        m = torch.nn.GRU(size, 256, depth, batch_first=True, bidirectional=True)
        m.load_state_dict({k[len(prefix):]: v for k, v in w.items() if k.startswith(prefix)})
        return m.to(device).eval()

    branches = {key: gru(key+'gru.', 768, 2) for key in ('reg_onset_model.', 'velocity_model.')}
    combine = gru('reg_onset_gru.', 176, 1)

    def norm(x, key):
        return F.batch_norm(x, w[key+'running_mean'], w[key+'running_var'],
                            w[key+'weight'], w[key+'bias'], eps=1e-5 if 'bn5' in key else .01)

    def head(x, key):
        for i in range(1, 5):
            base = key+f'conv_block{i}.'
            for j in (1, 2):
                x = F.conv2d(x, w[base+f'conv{j}.weight'], padding=1)
                x = norm(x, base+f'bn{j}.').relu_()
            x = F.avg_pool2d(x, (1, 2))
        x = F.linear(x.transpose(1, 2).flatten(2), w[key+'fc5.weight'])
        x = norm(x.transpose(1, 2), key+'bn5.').relu_().transpose(1, 2)
        x, _ = branches[key](x)
        return F.linear(x, w[key+'fc.weight'], w[key+'fc.bias']).sigmoid()

    @torch.inference_mode()
    def predict(audio):
        x = torch.as_tensor(audio, dtype=torch.float32, device=device)
        blocks = F.pad(x, (0, max(0, 160000-len(x)) + (-max(0,len(x)-160000)) % 144000))
        windows = blocks.unfold(0, 160000, 144000)
        parts = []
        for i, block in enumerate(windows):
            z = torch.stft(block, 2048, 160, window=window, return_complex=True)
            mel = z.abs().square().T @ w['logmel_extractor.melW']
            log = 10*torch.log10(mel.clamp_min(1e-10))
            features = norm(log.T[None], 'bn0.').transpose(1, 2).unsqueeze(1)
            features = features.contiguous(memory_format=torch.channels_last)
            onset = head(features, 'reg_onset_model.')
            velocity = head(features, 'velocity_model.')
            joined, _ = combine(torch.cat((onset, onset.sqrt()*velocity), dim=2))
            score = F.linear(joined, w['reg_onset_fc.weight'], w['reg_onset_fc.bias']).sigmoid()
            parts.append(score[0, 50 if i else 0:950 if i+1 < len(windows) else 1000])
        return torch.cat(parts)[:(len(audio)+159)//160].cpu().numpy()
    return predict


if __name__ == '__main__':
    checkpoint, data, track, output = sys.argv[1:]
    with np.load(data) as source:
        np.save(output, detector(Path(checkpoint))(source['guitars'][int(track)]))
