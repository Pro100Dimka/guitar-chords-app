"""Train a development checkpoint from complete songs. No evaluation audio here."""
import argparse
import json
import random
from pathlib import Path

import numpy as np
import torch
from torch.nn import functional as F

from model import MaskNet, export


def dataset(roots):
    songs = []
    seen = set()
    teacher = None
    for root in roots:
        meta = json.loads((root/'manifest.json').read_text())
        paths = sorted(root.glob('*.npz'))
        if len(paths) != meta['windows'] or meta['pcm'] in seen:
            raise ValueError('Incomplete or duplicate training song')
        if teacher and teacher != meta['teacher']:
            raise ValueError('Different teacher graphs')
        teacher = meta['teacher']
        seen.add(meta['pcm'])
        features, ratios = [], []
        for path in paths:
            with np.load(path, allow_pickle=False) as pair:
                features.append(pair['x'])
                p = pair['power']
                total = p.sum(-1, keepdims=True)
                soft = p / np.maximum(total, 1e-10)
                # A compressed energy weight retains low-level plucks.
                ratios.append((soft * total**.25).astype('f2'))
        songs.append((np.concatenate(features), np.concatenate(ratios)))
    return songs, dict(teacher=teacher, training=sorted(seen))


def batch(songs, size, frames):
    xx, yy = [], []
    for _ in range(size):
        x, y = random.choice(songs)
        idx = random.randrange(len(x)-frames+1)
        a = x[idx:idx+frames].astype('f')
        if random.random() < .5:
            # Swap left and right. Relative phase and balance reverse.
            a[:, :, 4:8] *= -1
            a[:, :, 12:] *= -1
        a[:, :, :4] += random.uniform(-.25, .25)
        xx.append(a)
        yy.append(y[idx:idx+frames])
    return (torch.from_numpy(np.stack(xx)).permute(0, 3, 1, 2),
            torch.from_numpy(np.stack(yy)).float().permute(0, 4, 3, 1, 2))


def train(args):
    random.seed(args.seed)
    torch.manual_seed(args.seed)
    songs, meta = dataset(args.songs)
    args.dest.mkdir(parents=True, exist_ok=False)
    model = MaskNet().to(memory_format=torch.channels_last)
    opt = torch.optim.AdamW(model.parameters(), lr=.003)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, args.steps, eta_min=.00025)
    print('parameters', sum(p.numel() for p in model.parameters()), flush=True)
    loss_sum = 0.
    for i in range(1, args.steps+1):
        x, y = batch(songs, 3, 48)
        opt.zero_grad(set_to_none=True)
        logits = model(x)
        loss = -(F.log_softmax(logits, 1)*y).sum()/y.sum().clamp_min(1e-8)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 3., error_if_nonfinite=True)
        opt.step()
        sched.step()
        loss_sum += float(loss.detach())
        if i % 50 == 0 or i == args.steps:
            print('step', i, 'loss', round(loss_sum/((i-1)%50+1), 4), flush=True)
            loss_sum = 0.
    torch.save(model.state_dict(), args.dest/'student.pt')
    export(model, args.dest/'student.onnx')
    meta.update(steps=args.steps, seed=args.seed)
    (args.dest/'manifest.json').write_text(json.dumps(meta, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('dest', type=Path)
    parser.add_argument('songs', nargs='+', type=Path)
    parser.add_argument('--steps', type=int, default=1200)
    parser.add_argument('--seed', type=int, default=71)
    train(parser.parse_args())
