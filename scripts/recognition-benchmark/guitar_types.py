"""Local research worker. Requires Meta DeFormer-S (CC BY-NC 4.0).
https://github.com/facebookresearch/DeFormer at REV and its official checkpoint.
"""
import hashlib
import sys
from pathlib import Path

import numpy as np

REV = '5adac7a7b51dab825457565a207fcfaae3d838cd'
CACHE = Path.home()/'.cache/freetune-stems/deformer-v1'
SHA = 'b29e871046261030f0d8a589d7d5f6db57b5779897cd9c0c4ede0c9f18dd2718'
RATE = 44100
WINDOW = 4*RATE


def load(*, compact=False):
    import torch
    sys.path.insert(0, str(CACHE/('DeFormer-'+REV)))
    import deformer
    path = CACHE/'deformer_s.pt'
    with path.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != SHA:
            raise ValueError('Invalid DeFormer-S checkpoint')
    torch.set_num_threads(2)
    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    if device == 'cuda':
        torch.cuda.set_per_process_memory_fraction(.60)
    model = deformer.load_model(path, device)
    ids = [model.cfg.sources.index(name) for name in ('ac_guitar', 'e_guitar')]
    if compact:
        # Experimental approximation. Keep the core band context in attention,
        # preserving original rotary positions. Only guitars reach the decoder.
        core = ('drums', 'bass', 'vocals', 'piano', 'ac_guitar', 'e_guitar')
        keep = [model.cfg.sources.index(name) for name in core]
        ids = [keep.index(i) for i in ids]
        body = model.bottleneck
        count = body.n_slots
        with torch.no_grad():
            for param in (body.expand.weight, body.expand.bias):
                rows = param.unflatten(0, (count, body.width))[keep]
                param.set_(rows.flatten(0, 1))
            body.expand.out_features = len(keep) * body.width
            for param in (body.embed, body.affine_scale, body.affine_shift):
                param.set_(param[keep])
            for layer in body.blocks:
                for attention in (layer.time_attn, layer.freq_attn):
                    positions = attention.ids.unflatten(0, (count, -1))
                    attention.ids = positions[keep].flatten(0, 1)
            body.n_slots = len(keep)
    # Decode only the two guitar slots.
    model.bottleneck.register_forward_hook(lambda module, args, output: output[:, ids])
    model.n_slots = len(ids)
    head = model.upsamplers[-1]
    if hasattr(head, 'slots'):
        head.slots = torch.nn.ModuleList([head.slots[i] for i in ids])

    class Chunk(torch.nn.Module):
        """Batch independent rows only. Keep each attention sequence intact."""
        def __init__(self, module, size, axis=0):
            super().__init__()
            self.module, self.size, self.axis = module, size, axis

        def forward(self, x):
            for part in x.split(self.size, dim=self.axis):
                part.copy_(self.module(part))
            return x

    for block in model.bottleneck.blocks:
        block.time_attn = Chunk(block.time_attn, 8)
        block.freq_attn = Chunk(block.freq_attn, 8)
        block.mlp = Chunk(block.mlp, 1, 1)
    for block in model.fusions:
        block.attn = Chunk(block.attn, 64)
        block.mlp = Chunk(block.mlp, 64)

    @torch.inference_mode()
    def predict(x):
        y = model(torch.from_numpy(x.T.copy())[None].to(device))[0].cpu().numpy()
        if not np.isfinite(y).all():
            raise ValueError('Non-finite guitar estimates')
        return y.transpose(0, 2, 1)
    return predict


def split(x, predict, *, active=None):
    """Decode both waveforms directly. Blend only adjacent window overlaps."""
    n = len(x)
    if not n:
        raise ValueError('Empty guitar bus')
    if n < WINDOW:
        x = np.pad(x, ((0, WINDOW-n), (0, 0)))
    # Distribute the overlap evenly so the last prediction never covers
    # just a few new samples. Use the full model context at both ends.
    hop = WINDOW - WINDOW//10
    count = 1 + (len(x)-WINDOW+hop-1)//hop
    starts = np.linspace(0, len(x)-WINDOW, count, dtype=int)
    output = np.zeros((2, len(x), 2), dtype=np.float32)
    end = 0
    for start in starts:
        block = x[start:start+WINDOW]
        if active is None or active(start, start+WINDOW):
            a, e = predict(block)
        else:
            a, e = np.zeros_like(block), block
        overlap = end-start
        if overlap:
            fade = np.sin(np.linspace(0, np.pi/2, overlap, dtype='f'))[:, None]**2
            output[:, start:end] *= 1-fade
            output[0, start:end] += fade*a[:overlap]
            output[1, start:end] += fade*e[:overlap]
        end = start+WINDOW
        output[0, start+overlap:end] = a[overlap:]
        output[1, start+overlap:end] = e[overlap:]
    return output[0, :n], output[1, :n]


if __name__ == '__main__':
    import soundfile as sf
    source, dest = map(Path, sys.argv[1:])
    audio, rate = sf.read(source, dtype='float32', always_2d=True)
    if rate != RATE or audio.shape[1] != 2:
        raise ValueError('Expected stereo guitar at 44100 Hz')
    acoustic, electric = split(audio, load())
    for name, track in [('Гитары', acoustic), ('Электрогитара', electric)]:
        print(name, float(track.std()), flush=True)
        sf.write(dest/(name+'.wav'), track, RATE, subtype='PCM_24')
