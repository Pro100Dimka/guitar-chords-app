"""Experimental six-source mask network. No dependency on pretrained four-stem weights."""
import torch
from torch import nn
from torch.nn import functional as F

from model import StereoNet, conv
from examples import BANDS, FRAMES


class RotaryBlock(nn.Module):
    """Self-attention along one axis of a compressed spectrogram."""
    def __init__(self, width=48, heads=3):
        super().__init__()
        self.heads = heads
        dim = width // heads
        angle = torch.arange(FRAMES)[:, None] * 10000. ** (-torch.arange(0, dim, 2) / dim)
        self.register_buffer('cos', angle.cos(), persistent=False)
        self.register_buffer('sin', angle.sin(), persistent=False)
        self.qkv = nn.Sequential(nn.LayerNorm(width), nn.Linear(width, width*3))
        self.out = nn.Linear(width, width)
        self.ff = nn.Sequential(nn.LayerNorm(width), nn.Linear(width, width*2),
                                nn.SiLU(), nn.Linear(width*2, width))

    def rotate(self, x):
        c, s = self.cos[:x.size(-2)], self.sin[:x.size(-2)]
        a, b = x.chunk(2, -1)
        return torch.cat((a*c-b*s, a*s+b*c), -1)

    def forward(self, x):
        batch, axis, length, width = x.shape
        q, k, v = self.qkv(x).reshape(batch*axis, length, 3, self.heads, -1).permute(2, 0, 3, 1, 4).unbind()
        att = F.scaled_dot_product_attention(self.rotate(q), self.rotate(k), v)
        x = x+self.out(att.transpose(1, 2).reshape(batch, axis, length, width))
        return x+self.ff(x)


class SparseRoFormer(nn.Module):
    """Keep detailed stereo skips, compress high frequencies more than low ones."""
    bands = (64, 64, 128)
    strides = (4, 8, 16)
    shares = staticmethod(StereoNet.shares)

    def __init__(self):
        super().__init__()
        self.fine = conv(16, 16)
        self.down = nn.ModuleList(nn.Conv2d(16, 48, (4, s), (4, s)) for s in self.strides)
        self.time = RotaryBlock()
        self.freq = RotaryBlock()
        self.up = nn.ModuleList(nn.ConvTranspose2d(48, 16, (4, s), (4, s)) for s in self.strides)
        self.head = nn.Sequential(conv(32, 24), nn.Conv2d(24, 32, 1))

    def forward(self, x):
        fine = self.fine(x)
        # Full ONNX windows have 340 frames. A diagnostic tail can end mid-stride.
        padded = fine if torch.jit.is_tracing() else F.pad(fine, (0, 0, 0, -x.size(2) % 4))
        parts = padded.split(self.bands, -1)
        h = torch.cat([layer(p) for layer, p in zip(self.down, parts)], -1)
        h = self.time(h.permute(0, 3, 2, 1))
        h = self.freq(h.transpose(1, 2)).permute(0, 3, 1, 2)
        sizes = [n//s for n, s in zip(self.bands, self.strides)]
        decoded = torch.cat([layer(p) for layer, p in zip(self.up, h.split(sizes, -1))], -1)
        y = self.head(torch.cat((fine, decoded[:, :, :x.size(2)]), 1))
        y = y.reshape(x.size(0), 8, 4, x.size(2), BANDS)
        return y[:, :6], y[:, 6:]
