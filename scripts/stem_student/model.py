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

    def contextualize(self, mid):
        return self.context(mid)

    def hidden(self, x):
        position = self.position.expand(x.size(0), 2, x.size(2), BANDS)
        fine = self.fine(torch.cat((x, position), 1))
        mid = self.medium(fine)
        low = self.contextualize(mid)
        mid = self.merge(torch.cat((mid, F.interpolate(low, scale_factor=(1, 4))), 1))
        return torch.cat((fine, F.interpolate(mid, scale_factor=(1, 4))), 1)

    def forward(self, x):
        logits = self.head(self.hidden(x))
        return logits.reshape(x.size(0), 6, 4, x.size(2), BANDS)


class ContextNet(MaskNet):
    """Frequency-wide cues and short attack paths at the inexpensive 16-band scale."""
    def __init__(self, initial=None):
        super().__init__()
        if initial is not None:
            self.load_state_dict(initial, strict=True)
        # Fuse all 16 frequency regions per frame, then look along time. One
        # global vector can condition a quiet harmonic on a distant loud one.
        self.summary = nn.Sequential(
            nn.Conv2d(48, 64, (1, 16), bias=False), nn.BatchNorm2d(64), nn.ReLU(),
            nn.Conv2d(64, 64, (5, 1), padding=(2, 0), bias=False),
            nn.BatchNorm2d(64), nn.ReLU(), nn.Conv2d(64, 48, 1))
        self.refine = nn.Sequential(conv(96, 64, 1), conv(64, 64),
                                    conv(64, 64, dilation=2), nn.Conv2d(64, 48, 1))
        # At step zero this residual is exactly zero. Keep the earlier
        # separator as the starting point and learn the correction.
        nn.init.zeros_(self.refine[-1].weight)
        nn.init.zeros_(self.refine[-1].bias)

    def contextualize(self, mid):
        short = self.context[1](self.context[0](mid))
        long = short
        for layer in list(self.context.children())[2:]:
            long = layer(long)
        joint = torch.cat((short, long+self.summary(short)), dim=1)
        return long+self.refine(joint)


class StereoNet(ContextNet):
    """Estimate separate stereo guitar shares while conserving the whole mix."""
    def __init__(self, initial=None):
        super().__init__()
        if initial is not None:
            self.load_state_dict(initial, strict=True)
        # Add context on the coarse time-frequency grid. Avoid another stack
        # of convolutions on the 256-band map.
        self.phrase = nn.Sequential(conv(48, 64, dilation=12), conv(64, 48, dilation=3),
                                    nn.Conv2d(48, 48, 1))
        self.pan = nn.Conv2d(24, 8, 1)
        for layer in (self.phrase[-1], self.pan):
            nn.init.zeros_(layer.weight)
            nn.init.zeros_(layer.bias)

    def contextualize(self, mid):
        coarse = super().contextualize(mid)
        return coarse+self.phrase(coarse)

    def forward(self, x):
        h = self.hidden(x)
        for layer in list(self.head.children())[:-1]:
            h = layer(h)
        shape = (x.size(0), -1, 4, x.size(2), BANDS)
        return self.head[-1](h).reshape(shape), self.pan(h).reshape(shape)

    @staticmethod
    def shares(logits, pan):
        # Scale all other sources proportionally. For a correction d in
        # [-1,1], g' = g + d*g*(1-g) stays in [0,1] even in silence.
        return StereoNet.distribute(logits, pan.tanh())

    @staticmethod
    def distribute(logits, correction):
        base = logits.softmax(1)
        g = base[:, 4:5]
        delta = correction*g
        other = base[:, :, None]*(1-delta[:, None])
        return torch.cat((other[:, :4], other[:, 4:5]+delta[:, None], other[:, 5:]), 1)


class SpatialNet(StereoNet):
    """Remove the common gain of stereo corrections, retaining their difference."""
    @staticmethod
    def shares(logits, pan):
        gain = pan.tanh()
        side = (gain[:, :1]-gain[:, 1:])*.5
        return StereoNet.distribute(logits, torch.cat((side, -side), dim=1))


class VocalNet(SpatialNet):
    """Sharpen only voice versus guitar, conserving their combined stereo share."""
    @staticmethod
    def shares(logits, pan):
        masks = SpatialNet.shares(logits, pan)
        voice, guitar = masks[:, 3:4], masks[:, 4:5]
        # A soft correction only where voice dominates. Never route a
        # possible voice back into guitar. Ties and solo parts are unchanged.
        delta = guitar*torch.relu(voice-guitar)
        return torch.cat((masks[:, :3], voice+delta, guitar-delta, masks[:, 5:]), dim=1)


class Separator(nn.Module):
    """Same 44.1 kHz window, output order and Rust overlap-add as the baseline."""
    def __init__(self, net):
        super().__init__()
        self.net = net
        self.register_buffer('window', torch.from_numpy(WINDOW))
        # Each pair shares a mask. Nyquist uses the last pair's gain.
        self.register_buffer('mask_index', (torch.arange(SIZE//2+1)//2).clamp_max(SIZE//4-1),
                             persistent=False)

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
        if isinstance(logits, tuple):
            masks = self.net.shares(*logits)[0].permute(0, 1, 3, 4, 2)
            channels = 2
        else:
            masks = logits.softmax(1)[0].permute(0, 2, 3, 1)
            channels = 1
        # Transpose the two input channels before broadcasting to six stems.
        # The final multiply now writes the renderer's layout directly.
        masks = masks.reshape(6, channels, FRAMES, SIZE//4, 1).transpose(2, 4)
        masks = masks.index_select(3, self.mask_index)
        spectrum = (z.transpose(1, 3)*masks).reshape(12, 2, SIZE//2+1, FRAMES)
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
