"""Inference-only tensor operations for the local lead MelBandRoformer."""

import torch
from torch.nn import functional as F


class Normalization(torch.nn.Module):
    """Fuse L2 normalization and the sqrt(width) scaling into RMSNorm."""

    def __init__(self, layer):
        super().__init__()
        self.register_buffer("weight", layer.gamma.detach())

    def forward(self, x):
        # Match the L2 floor (1e-12) on quiet frames.
        return F.rms_norm(x, (x.size(-1),), self.weight, 1e-24 / x.size(-1))


class Rotation(torch.nn.Module):
    """Apply each RoPE angle to the corresponding adjacent pair of channels."""

    def __init__(self, layer):
        super().__init__()
        self.original = layer
        self.register_buffer("phase", None, persistent=False)

    def rotate_queries_or_keys(self, x):
        length = x.size(-2)
        if self.phase is None or self.phase.size(0) != length:
            seq = self.original.get_seq_pos(length, device=x.device, dtype=x.dtype)
            angles = self.original(seq, seq_len=length, offset=0)
            theta = angles[..., ::2].float()
            factors = torch.polar(torch.ones_like(theta), theta)
            self.phase = (
                factors.to(torch.complex32) if x.dtype == torch.float16 else factors
            )
        pairs = torch.view_as_complex(x.unflatten(-1, (-1, 2)))
        return torch.view_as_real(pairs * self.phase).flatten(-2)


def optimize(model):
    """Only replace the transformer operations used by the verified lead model."""
    if not hasattr(F, "rms_norm") or not hasattr(torch, "complex32"):
        return
    for layer in model.layers:
        for transformer in layer:
            transformer.norm = Normalization(transformer.norm)
            for attention, feed_forward in transformer.layers:
                attention.norm = Normalization(attention.norm)
                attention.rotary_embed = Rotation(attention.rotary_embed)
                feed_forward.net[0] = Normalization(feed_forward.net[0])
