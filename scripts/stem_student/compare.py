"""Compare rendered stereo sources over an entire held-out file, before cleanup."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path

import numpy as np

from examples import LABELS, N, RATE, add_spectrum, decode, library, session, windows


def render(lib, handle, net, pool, buf, audio, last):
    outputs = net.run(None, {'mix': buf})
    add_spectrum(*outputs, pool, lib)
    out = np.empty((6, N, 2), 'f')
    count = lib.stems_render(handle, audio.ctypes.data, outputs[0].ctypes.data,
                             len(audio), last, out.ctypes.data)
    if count != (len(audio) if last else lib.stems_stride()):
        raise ValueError('Renderer length error')
    return out[:, :count]


def evaluate(teacher, checkpoint, song):
    meta = json.loads((checkpoint/'manifest.json').read_text())
    if hashlib.sha256(teacher.read_bytes()).hexdigest() != meta['teacher']:
        raise ValueError('Teacher changed')
    audio = decode(song)
    digest = hashlib.sha256(audio).hexdigest()
    if digest in meta['training']:
        raise ValueError('Training recording is not eligible for independent evaluation')
    lib = library()
    nets = session(teacher), session(checkpoint/'student.onnx')
    handles = [lib.stems_new() for _ in nets]
    stats = np.zeros((4, 6), 'd')
    written = 0
    try:
        with ThreadPoolExecutor(3) as pool:
            for start, buf, valid in windows(audio, lib.stems_stride()):
                ref, prediction = [render(lib, h, net, pool, buf, audio[start:start+valid],
                                          start+valid == len(audio)) for h, net in zip(handles, nets)]
                if written != start:
                    raise ValueError('Misaligned blocks')
                written += ref.shape[1]
                for row, values in zip(stats, (ref*ref, prediction*prediction,
                                               ref*prediction, (prediction-ref)**2)):
                    row += values.sum((1, 2), dtype='d')
    finally:
        for h in handles:
            lib.stems_free(h)
    if written != len(audio):
        raise ValueError('Incomplete evaluation')
    results = {}
    for name, (p, q, cross, error) in zip(LABELS, stats.T):
        results[name] = dict(snr_db=10*np.log10(p/max(error, 1e-30)) if p else None,
                             cosine=cross/np.sqrt(p*q) if p*q else None,
                             rms_ratio=np.sqrt(q/p) if p else None)
    return dict(samples=written, rate=RATE, pcm=digest, sources=results)


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    for arg in ('teacher', 'checkpoint', 'song'):
        cli.add_argument(arg, type=Path)
    args = cli.parse_args()
    print(json.dumps(evaluate(args.teacher, args.checkpoint, args.song), indent=2, allow_nan=False))
