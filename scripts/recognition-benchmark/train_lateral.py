"""Classify lateral mono content before trusting its pan. See models/SPATIAL.md."""
import csv
import sys
import zipfile
from pathlib import Path

import numpy as np
from prepare_routes import singing, checksum

EDGES = [1, 5, 7, 10, 14, 19, 25, 33, 44, 58, 77, 102, 136, 182, 240, 320, 513]


def features(samples):
    frames = np.lib.stride_tricks.sliding_window_view(samples, 1024)[::256]
    spec = np.abs(np.fft.rfft(frames * np.hanning(1025)[:-1]))
    spans = np.stack([spec[:, a:b].max(1) for a, b in zip(EDGES, EDGES[1:])], axis=1)
    peak = spans.max(1, keepdims=True) + 1e-10
    color = np.log(.001 + spans / peak) / 3
    change = []
    for offset in [-8, -4, -1, 1, 4, 8]:
        other = np.roll(spec, offset, axis=0)
        change.append(np.sum(abs(spec-other), axis=1) / (np.sum(spec+other, axis=1)+1e-10))
    for source in (spec[:,:60], spec[:,60:]):
        change.append(source.max(1)/(source.sum(1)+1e-10))
    selected = (peak[:,0] > peak.max()*.045)
    selected[:8] = selected[-8:] = False
    return np.column_stack((color, *change))[selected][::3]


def train(gset, path):
    rng = np.random.default_rng(17542)
    with Path(__file__).with_name('inputs.csv').open() as f:
        rows = [r for r in csv.DictReader(f) if r['dataset']=='GuitarSet' and r['split']=='train'][::3]
    data = [[], []]
    with zipfile.ZipFile(path) as z:
        ids = sorted(n for n in z.namelist() if n.startswith('Audio/') and n.endswith('.wav'))[30:]
        for k in range(max(len(rows), len(ids))):
            for cls in (0,1):
                if cls:
                    if k >= len(ids):
                        continue
                    x = singing(z, ids[k])
                else:
                    item = gset/(rows[k]['id']+'.pcm')
                    assert checksum(item)==rows[k]['pcm_sha256']
                    x = np.fromfile(item,'<i2').astype(float)
                # Independent changes in speed, filtering and delayed reflections.
                x = np.interp(np.arange(0,len(x),rng.uniform(.84,1.16)),np.arange(len(x)),x)
                x[1:] += x[:-1]*rng.uniform(-.62,.55)
                d = rng.integers(20,1100)
                x[d:] += x[:-d]*rng.uniform(-.25,.25)
                data[cls].append(features(x))
    def stack(block):
        pairs=[np.vstack(parts[block]) for parts in data]
        return np.vstack(pairs).astype('f'), np.repeat([0.,1.], list(map(len,pairs))).astype('f')
    x,y = stack(slice(None,-6))
    xv,yv = stack(slice(-6,None))
    w = rng.normal(0,.25,(25,24)).astype('f')
    v = rng.normal(0,.25,25).astype('f')
    def forward(z):
        a = np.maximum(z@w[:-1]+w[-1],0)
        return a,1/(1+np.exp(-(a@v[:-1]+v[-1])))
    for i in range(4500):
        idx = rng.integers(len(y),size=512)
        h,p = forward(x[idx])
        d = (p-y[idx]) / (len(idx)*2*np.where(y[idx]>0,y.mean(),1-y.mean()))
        eta = .22 if i<3000 else .08
        delta = d[:,None] * v[None,:-1] * (h>0)
        v[:-1] -= eta * (h.T @ d)
        v[-1] -= eta * d.sum()
        w[:-1] -= eta * (x[idx].T @ delta)
        w[-1] -= eta * delta.sum(0)
    _,p = forward(xv)
    print("held-out clips, frame classification", len(yv), [float(((p>.5)==yv)[yv==c].mean()) for c in [0,1]], file=sys.stderr)
    for row in [*w.T,v]:
        print(' '.join(f'{val:.7g}' for val in row))


if __name__ == '__main__':
    train(*map(Path,sys.argv[1:]))
