"""Experimental six-stem stereo student. PyTorch is only needed to train/export."""
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F

from examples import BANDS, EPS, FRAMES, HOP, LEFT, N, RIGHT, SIZE, WINDOW


def conv(cin, cout, size=3, dilation=1):
    return nn.Sequential(
        nn.Conv2d(cin, cout, size, dilation=(dilation, 1),
                  padding=(size//2*dilation, size//2), bias=False),
        nn.BatchNorm2d(cout), nn.ReLU())


class MaskNet(nn.Module):
    """Shared frequency pyramid, with full time resolution at every level."""
    def __init__(self):
        super().__init__()
        self.fine = nn.Sequential(conv(18, 24, 1), conv(24, 24))
        self.medium = nn.Sequential(nn.AvgPool2d((1, 4)), conv(24, 32), conv(32, 32))
        self.context = nn.Sequential(nn.AvgPool2d((1, 4)), conv(32, 48),
                                     conv(48, 48, dilation=2), conv(48, 48, dilation=4),
                                     conv(48, 48, dilation=8), conv(48, 48))
        self.merge = nn.Sequential(conv(80, 32, 1), conv(32, 32))
        self.head = nn.Sequential(conv(56, 32, 1), conv(32, 24), nn.Conv2d(24, 24, 1))
        hz = torch.arange(BANDS).float()
        self.register_buffer('position', torch.stack([hz/BANDS, torch.log1p(hz)/6])[None, :, None])

    def forward(self, x):
        position = self.position.expand(x.size(0), 2, x.size(2), BANDS)
        fine = self.fine(torch.cat((x, position), 1))
        mid = self.medium(fine)
        low = self.context(mid)
        mid = self.merge(torch.cat((mid, F.interpolate(low, scale_factor=(1, 4))), 1))
        logits = self.head(torch.cat((fine, F.interpolate(mid, scale_factor=(1, 4))), 1))
        return logits.reshape(x.size(0), 6, 4, x.size(2), BANDS)


class Separator(nn.Module):
    """Same 44.1 kHz window, output order and Rust overlap-add as the baseline."""
    def __init__(self, net):
        super().__init__()
        self.net = net
        self.register_buffer('window', torch.from_numpy(WINDOW))

    def forward(self, mix):
        x = F.pad(mix[0], (LEFT, RIGHT))
        z = torch.stft(x, SIZE, HOP, window=self.window, center=False, return_complex=False)
        # [channel, time, bin, real/imaginary]
        z = z.permute(0, 2, 1, 3)
        pairs = z[:, :, :-1].reshape(2, FRAMES, BANDS, 4, 2, 2)
        lr = (pairs*pairs).sum((-1, -2))
        energy = lr[0]+lr[1]+EPS
        a, b = pairs[0], pairs[1]
        re = (a*b).sum((-1, -2))
        im = (a[..., 1]*b[..., 0]-a[..., 0]*b[..., 1]).sum(-1)
        features = torch.cat((energy.log()*.2, (lr[0]-lr[1])/energy,
                              2*re/energy, 2*im/energy), -1)
        logits = self.net(features.permute(2, 0, 1).unsqueeze(0))
        masks = logits.softmax(1)[0].permute(0, 2, 3, 1).reshape(6, FRAMES, 1024)
        # The same real ratio on L/R preserves the original stereo phase.
        masks = masks.unsqueeze(-1).expand(6, FRAMES, 1024, 2).reshape(6, FRAMES, 2048)
        masks = torch.cat((masks, masks[:, :, -1:]), 2)
        spectrum = z.unsqueeze(0)*masks[:, None, :, :, None]
        spectrum = spectrum.permute(0, 1, 4, 3, 2).reshape(12, 2, 2049, FRAMES)
        # Existing synthesis adds the frequency estimate to the time estimate.
        wave = (mix*0).unsqueeze(1).expand(1, 6, 2, N)
        return wave, spectrum


def export(net, dest: Path):
    import onnx
    model = Separator(net).eval()
    torch.onnx.export(model, torch.zeros(1, 2, N), str(dest), opset_version=17,
                      dynamo=False, input_names=['mix'],
                      output_names=['/Add_4_output_0', '/real_istft/Reshape_output_0'])
    onnx.checker.check_model(str(dest))
