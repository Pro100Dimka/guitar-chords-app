"""GTP frontend compatible with the Riley checkpoint."""
import torch
from torch import nn


class Spectrogram(nn.Module):
    def __init__(self, n_fft, hop_length, **kwargs):
        super().__init__()
        self.n_fft = n_fft
        self.hop = hop_length
        self.stft = nn.Module()
        for key in ("conv_real", "conv_imag"):
            setattr(self.stft, key, nn.Conv1d(1, n_fft//2+1, n_fft, bias=False))
        self.register_buffer("window", torch.hann_window(n_fft), persistent=False)

    def forward(self, x):
        z = torch.stft(x, self.n_fft, self.hop, window=self.window, return_complex=True)
        return z.abs().square().transpose(1, 2)[:, None]


class LogmelFilterBank(nn.Module):
    def __init__(self, n_fft, n_mels, **kwargs):
        super().__init__()
        self.melW = nn.Parameter(torch.empty(n_fft//2+1, n_mels))

    def forward(self, x):
        return 10*torch.log10((x @ self.melW).clamp_min(1e-10))
