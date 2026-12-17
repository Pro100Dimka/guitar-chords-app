"""Train a development checkpoint from complete songs. No evaluation audio here."""
import argparse
import json
import random
from pathlib import Path

import numpy as np
import torch
from torch.nn import functional as F

from model import ContextNet, MaskNet, StereoNet, export


def dataset(roots, stereo=False):
    songs = []
    seen = set()
    teacher = None
    for root in roots:
        meta = json.loads((root/'manifest.json').read_text())
        paths = sorted(root.glob('*.npz'))
        if not paths or len(paths) != meta['windows'] or meta['pcm'] in seen:
            raise ValueError('Incomplete or duplicate training song')
        if teacher and teacher != meta['teacher']:
            raise ValueError('Different teacher graphs')
        teacher = meta['teacher']
        seen.add(meta['pcm'])
        features, ratios, gains = [], [], []
        for path in paths:
            with np.load(path, allow_pickle=False) as pair:
                features.append(pair['x'])
                if stereo:
                    gains.append(pair['guitar'])
                p = (np.square(pair['amplitude'], dtype='f') if 'amplitude' in pair
                     else pair['power'])
                total = p.sum(-1, keepdims=True)
                soft = p / np.maximum(total, 1e-10)
                # A compressed energy weight retains low-level plucks.
                ratios.append((soft * total**.25).astype('f2'))
        fields = [features, ratios, gains] if stereo else [features, ratios]
        songs.append(tuple(np.concatenate(a) for a in fields))
    return songs, dict(teacher=teacher, training=sorted(seen))


def distillation_loss(logits, weighted, balance=False):
    # Target is power share multiplied by a compressed per-bin energy.
    logp = F.log_softmax(logits, 1)
    loss = -(logp*weighted).sum()/weighted.sum().clamp_min(1e-8)
    if not balance:
        return loss
    # Penalize leakage as well as missing quiet sources. Pool across examples
    # and cap the contribution of near-silent stems to avoid unstable ratios.
    estimate = logp.exp()*weighted.sum(1, keepdim=True)
    dims = (0, 2, 3, 4)
    amount = weighted.sum(dims)
    error = (estimate-weighted).abs().sum(dims)
    floor = (.1*amount.mean()).clamp_min(1e-8)
    return loss + .25*(error/(estimate.sum(dims)+amount+floor)).mean()


def stereo_loss(outputs, weighted, gains, features):
    logits, pan = outputs
    base = distillation_loss(logits, weighted, balance=True)
    g = logits.softmax(1)[:, 4:5]
    pred = g+pan.tanh()*g*(1-g)
    # Weight by the energy in the actual channel, including quiet attacks.
    balance = features[:, 4:8].clamp(-1., 1.)
    weight = torch.stack((1+balance, 1-balance), 1).sqrt()*weighted.sum(1, keepdim=True)
    residual = pred-gains
    norm = weight.sum().clamp_min(1e-8)
    envelope = (weight*residual.abs()).sum()/norm
    # Time is the penultimate dimension. Match changes as well as sustained energy.
    changes = (weight[..., 1:, :]*residual.diff(dim=-2).abs()).sum()/norm
    return base + 1.5*envelope + .5*changes


def batch(songs, size, frames):
    xx, yy, gg = [], [], []
    for _ in range(size):
        x, y, *extra = random.choice(songs)
        idx = random.randrange(len(x)-frames+1)
        a = x[idx:idx+frames].astype('f')
        swap = random.random() < .5
        if swap:
            # Swap left and right. Relative phase and balance reverse.
            a[:, :, 4:8] *= -1
            a[:, :, 12:] *= -1
        a[:, :, :4] += random.uniform(-.25, .25)
        xx.append(a)
        yy.append(y[idx:idx+frames])
        if extra:
            target = extra[0][idx:idx+frames]
            gg.append(target[..., ::-1] if swap else target)
    data = (torch.from_numpy(np.stack(xx)).permute(0, 3, 1, 2),
            torch.from_numpy(np.stack(yy)).float().permute(0, 4, 3, 1, 2))
    if gg:
        return (*data, torch.from_numpy(np.stack(gg)).float().permute(0, 4, 3, 1, 2)/255)
    return data


def train(args):
    if args.steps < 1:
        raise ValueError('Expected at least one update')
    random.seed(args.seed)
    torch.manual_seed(args.seed)
    sparse = getattr(args, 'sc_roformer', False)
    if sparse and args.initial:
        raise ValueError('SC-RoFormer needs its own weights')
    if sparse:
        args.stereo = True
    if args.stereo and not args.initial and not sparse:
        raise ValueError('StereoNet requires ContextNet weights')
    songs, meta = dataset(args.songs, args.stereo)
    args.dest.mkdir(parents=True, exist_ok=False)
    if sparse:
        from sc_roformer import SparseRoFormer
        model = SparseRoFormer()
    elif args.initial:
        prior = json.loads((args.initial/'manifest.json').read_text())
        if prior['teacher'] != meta['teacher']:
            raise ValueError('Teacher changed since initial training')
        meta['training'] = sorted(set(meta['training']).union(prior['training']))
        cls = StereoNet if args.stereo else ContextNet
        model = cls(torch.load(args.initial/'student.pt', map_location='cpu', weights_only=True))
    else:
        model = MaskNet()
    model.to(memory_format=torch.channels_last)
    meta['architecture'] = type(model).__name__
    opt = torch.optim.AdamW(model.parameters(), lr=.0015 if args.initial else .003)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, args.steps, eta_min=.00015 if args.initial else .00025)
    print('parameters', sum(p.numel() for p in model.parameters()), flush=True)
    loss_sum = 0.
    for i in range(1, args.steps+1):
        x, y, *extra = batch(songs, 2, 96) if args.stereo else batch(songs, 3, 48)
        opt.zero_grad(set_to_none=True)
        logits = model(x)
        loss = (stereo_loss(logits, y, extra[0], x) if args.stereo
                else distillation_loss(logits, y, balance=bool(args.initial)))
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 3., error_if_nonfinite=True)
        opt.step()
        sched.step()
        loss_sum += float(loss.detach())
        if i % 50 == 0 or i == args.steps:
            print('step', i, 'loss', round(loss_sum/((i-1)%50+1), 4), flush=True)
            loss_sum = 0.
        if i % 500 == 0 or i == args.steps:
            pending = args.dest/'student.tmp'
            torch.save(model.state_dict(), pending)
            pending.replace(args.dest/'student.pt')
    export(model, args.dest/'student.onnx')
    meta.update(steps=args.steps, seed=args.seed)
    (args.dest/'manifest.json').write_text(json.dumps(meta, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('dest', type=Path)
    parser.add_argument('songs', nargs='+', type=Path)
    parser.add_argument('--initial', type=Path, help='MaskNet checkpoint for ContextNet training')
    parser.add_argument('--stereo', action='store_true', help='Train StereoNet from ContextNet')
    parser.add_argument('--sc-roformer', action='store_true', help='Train six-source sparse rotary model from scratch')
    parser.add_argument('--steps', type=int, default=1200)
    parser.add_argument('--seed', type=int, default=71)
    train(parser.parse_args())
