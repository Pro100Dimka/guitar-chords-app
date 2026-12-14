"""Train the small stereo source estimator offline (see SPATIAL.md)."""
import argparse
import csv
import sys
import zipfile
from pathlib import Path

import numpy as np
from prepare_routes import singing, checksum
from train_masks import scene

rng = np.random.default_rng(731448)
R = 16000


def fragment(x):
    n = 3 * R
    begin = rng.integers(max(1, len(x) - n + 1))
    x = np.resize(x[begin:begin+n], n).astype(float)
    return x / max(np.mean(x ** 2) ** .5, 1e-7)


def pair(bank, voices):
    stems, _ = scene()
    pan = rng.uniform(-.95, .95, (6, 1))
    pan[:3] *= rng.choice([.01, .1, .4, 1.], p=[.32, .23, .15, .3])
    if rng.random() < .78:
        stems[3] = fragment(bank[rng.integers(len(bank))]) * rng.uniform(.09, .42)
    if rng.random() < .62:
        stems[0] = fragment(voices[rng.integers(len(voices))]) * rng.uniform(.06, .4)
    if rng.random() < .15:
        pan[3] = 0.
    if rng.random() < .09:
        stems[3] = 0.
    if rng.random() < .12:
        stems[[0, 1, 2, 4, 5]] = 0.
    side = stems * pan
    if rng.random() < .29:
        second = fragment(bank[rng.integers(len(bank))]) * rng.uniform(.06, .29)
        stems[3] += second
        side[3] -= second * pan[3]
    for k in range(6):
        if rng.random() < .52:
            delay = rng.integers(12, 1410)
            side[k, delay:] += stems[k, :-delay] * rng.uniform(-.28, .28)
    if rng.random() < .23:
        side.fill(0.)
    return np.stack((stems, side))


def sample(bank, voices):
    audio = pair(bank, voices)
    frames = np.lib.stride_tricks.sliding_window_view(audio, 1024, axis=-1)[:, :, ::256]
    spec = np.fft.rfft(frames * np.hanning(1025)[:-1])
    m, s = spec.sum(axis=1)
    a = np.hypot(abs(m), abs(s))
    p = a[8:-8] ** 1.3
    if p.sum() == 0:
        return sample(bank, voices)
    idx = rng.choice(p.size, 1152, p=p.ravel()/p.sum())
    i, k = np.unravel_index(idx, p.shape)
    i += 8
    peak = a.max(1)[i]
    floor = peak * 1e-4 + 1e-12
    amp = a[i, k] + floor

    def ratio(x):
        return np.clip(np.log((x+floor)/amp), -5, 5)*.4

    def at(b):
        return a[i, np.clip(b, 0, 512)]

    def space(t):
        return abs(s[t, k]) / (a[t, k]+floor)

    # Interchannel covariance, dominance and local spatial persistence.
    x = [np.log2(1+k)*.35, np.minimum(k, 12)/6, np.minimum(k, 50)/25,
         ratio(peak), space(i)*2, abs(s).max(1)[i]/(peak+floor)*2,
         abs((m[i,k]*s[i,k].conj()).real)/amp**2*4,
         abs((m[i,k]*s[i,k].conj()).imag)/amp**2*4,
         space(i-3)*2, space(i+3)*2]
    for d in (1, 2, 5, 12):
        x.append(ratio((at(k+d) + at(k-d))*.5))
    for dt in (-8, -3, -1, 1, 3, 8):
        x.append(ratio(a[i+dt,k]))
    for b in (k//2, k//3, k*2, k*3, k*4):
        x.append(ratio(np.maximum.reduce([at(b+j) for j in (-1, 0, 1)])))
    for lo, hi in [(1,5),(5,16),(16,60),(60,150),(150,512)]:
        x.append(ratio(a[:,lo:hi].max(1)[i]))
    # Change in instantaneous phase velocity, invariant to absolute time.
    for channel in (m, s):
        c = channel[i,k]
        z = channel[i-1,k]*channel[i+1,k]
        x.append((np.abs(z*c.conj()**2)-(z*c.conj()**2).real) /
                 ((abs(z)+floor**2)*(abs(c)**2+floor**2)))
    power = (abs(spec[:,:,i,k])**2).sum(0).T
    return np.stack(x, axis=1).astype('f'), (power/np.maximum(power.sum(1, keepdims=True),1e-15)).astype('f')


def main(gset, archive):
    with Path(__file__).with_name('inputs.csv').open() as f:
        takes = [r for r in csv.DictReader(f) if r['dataset']=='GuitarSet' and r['split']=='train']
    # Exclude the comparison voices, including the older paired benchmark.
    with zipfile.ZipFile(archive) as z:
        ids = sorted(n for n in z.namelist() if n.startswith('Audio/') and n.endswith('.wav'))[30:]
        voices = [singing(z, n).astype("f") for n in ids]
    def load(r):
        file = gset / (r['id']+'.pcm')
        assert checksum(file) == r['pcm_sha256']
        return np.fromfile(file,'<i2')
    bank = [load(r) for r in takes[::3]]
    x, y = (np.concatenate(a) for a in zip(*(sample(bank, voices) for _ in range(480))))
    del bank, voices
    # Adam on soft ideal power-ratio masks. Hold the final scenes out of the optimizer.
    w = [rng.normal(0, (1.5/n)**.5, (n+1,m)).astype('f') for n,m in [(32,32),(32,16),(16,6)]]
    first, second = [[np.zeros_like(a) for a in w] for _ in range(2)]
    def forward(inp):
        layers = [inp]
        for h in w[:-1]:
            layers.append(np.maximum(layers[-1] @ h[:-1] + h[-1], 0))
        logits = layers[-1] @ w[-1][:-1] + w[-1][-1]
        z = np.exp(logits-logits.max(1, keepdims=True))
        return layers, z / z.sum(1, keepdims=True)
    end = len(x) - 24*1152
    step = 0
    for epoch in range(32):
        order = rng.permutation(end)
        for start in range(0,end,1024):
            ids = order[start:start+1024]
            step += 1
            layers, pred = forward(x[ids])
            grad = (pred-y[ids])/len(ids)
            for j in reversed(range(3)):
                dw = np.vstack((layers[j].T @ grad, grad.sum(0)))
                grad = (grad @ w[j][:-1].T)*(layers[j]>0)
                first[j] = first[j]*.9 + dw*.1
                second[j] = second[j]*.999 + dw**2*.001
                eta = .003 if epoch < 24 else .0007
                w[j] -= eta * (1-.999**step)**.5/(1-.9**step) * first[j] / (np.sqrt(second[j])+1e-8)
        _, p = forward(x[end:])
        print(epoch, (p.argmax(1)==y[end:].argmax(1)).mean(), np.mean((p[:,3]-y[end:,3])**2), file=sys.stderr, flush=True)
    for layer in w:
        for row in layer.T:
            print(' '.join(f'{v:.7g}' for v in row))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('gset', type=Path)
    parser.add_argument('archive', type=Path)
    main(**vars(parser.parse_args()))
