"""Generate local distillation examples from the unmodified six-source mobile graph."""
import argparse
import hashlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'stems'))
from separate import N, RATE, LABELS, add_spectrum, library, decode

SIZE, HOP, FRAMES, LEFT = 4096, 1024, 340, 3584
RIGHT = SIZE + (FRAMES - 1)*HOP - N - LEFT
GROUP, BANDS = 8, 256
WINDOW = np.hanning(SIZE+1)[:-1].astype('f') / 64
EPS = 1e-10


def spectrum(x):
    padded = np.pad(x, ((0, 0), (LEFT, RIGHT)))
    frames = np.lib.stride_tricks.sliding_window_view(padded, SIZE, axis=-1)[:, ::HOP]
    return np.fft.rfft(frames * WINDOW, axis=-1).astype('complex64')


def features(z):
    # Four pairs of FFT bins per band. Retain panning, phase and stereo power.
    l, r = z[:, :, :-1].reshape(2, FRAMES, BANDS, 4, 2)
    pl, pr = [(s.real**2+s.imag**2).sum(-1) for s in (l, r)]
    cross = (l*r.conj()).sum(-1)
    p = pl + pr + EPS
    return np.concatenate([np.log(p)*.2, (pl-pr)/p, 2*cross.real/p, 2*cross.imag/p], axis=-1)


def targets(wave):
    power = []
    for stem in wave:
        z = spectrum(stem)[:, :, :-1]
        power.append((z.real**2+z.imag**2).sum(0).reshape(FRAMES, BANDS, 4, 2).sum(-1))
    return np.stack(power, -1)


def windows(audio, stride):
    for i in range(0, len(audio), stride):
        block = audio[i:i+N]
        buf = np.zeros((1, 2, N), 'f')
        buf[0, :, :len(block)] = block.T
        yield i, buf, len(block)
        if i+N >= len(audio):
            return


def session(model):
    import onnxruntime as ort
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 6
    opts.enable_mem_pattern = False
    return ort.InferenceSession(str(model), opts, providers=['CPUExecutionProvider'])


def stereo_projection(mix, guitar):
    """Least-squares real gain per channel and pair, preserving mixture phase."""
    def pairs(z):
        return z[:, :, :-1].reshape(2, FRAMES, BANDS, 4, 2)
    original = pairs(mix)
    dot = (pairs(spectrum(guitar))*original.conj()).real.sum(-1)
    energy = (original.real**2+original.imag**2).sum(-1)
    return np.clip(dot/(energy+EPS), 0., 1.).transpose(1, 2, 3, 0)


def generate(model, song, dest, stereo=False):
    audio = decode(song)
    lib, net = library(), session(model)
    stride = lib.stems_stride()
    dest.mkdir(parents=True, exist_ok=False)
    with ThreadPoolExecutor(3) as pool:
        for i, buf, valid in windows(audio, stride):
            wave, spec = net.run(None, {'mix': buf})
            add_spectrum(wave, spec, pool, lib)
            del spec
            z = spectrum(buf[0])
            x = features(z)
            y = targets(wave[0])
            # Do not count padded tails or the overlapping context twice.
            centers = np.arange(FRAMES)*HOP + SIZE//2 - LEFT
            count = valid if i+valid == len(audio) else stride
            mask = (centers >= 0) & (centers < count)
            # Store amplitudes instead of powers so half precision can represent
            # quiet targets. The loss still uses float32 power.
            extra = {}
            if stereo:
                gains = stereo_projection(z, wave[0, 4])
                extra['guitar'] = np.rint(gains[mask]*255).astype('u1')
            np.savez(dest/f'{i:09}.npz', x=x[mask].astype('f2'), **extra,
                     amplitude=np.sqrt(y[mask]).astype('f2'))
            print(i+valid, len(audio), flush=True)
    # A timed-out job never publishes a complete manifest.
    import json
    meta = dict(samples=len(audio), rate=RATE, sources=LABELS,
                teacher=hashlib.sha256(model.read_bytes()).hexdigest(),
                pcm=hashlib.sha256(audio).hexdigest(), windows=i//stride+1)
    (dest/'manifest.json').write_text(json.dumps(meta), encoding='utf8')


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    for key in ('model', 'song', 'dest'):
        cli.add_argument(key, type=Path)
    cli.add_argument('--stereo', action='store_true')
    args = cli.parse_args()
    generate(args.model, args.song, args.dest, args.stereo)
