"""Evaluation only. Save the teacher's aligned guitar and vocal buses."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import argparse
import hashlib
import json
import numpy as np

from examples import decode, library, session, windows
from compare import render


def reference(song, model, checkpoint, dest):
    audio = decode(song)
    meta = json.loads((checkpoint/'manifest.json').read_text())
    if hashlib.sha256(audio).hexdigest() in meta['training']:
        raise ValueError('Training audio')
    if hashlib.sha256(model.read_bytes()).hexdigest() != meta['teacher']:
        raise ValueError('Different teacher')
    lib, net = library(), session(model)
    handle = lib.stems_new()
    try:
        with ThreadPoolExecutor(3) as pool, dest.open('xb') as output:
            for start, buf, valid in windows(audio, lib.stems_stride()):
                out = render(lib, handle, net, pool, buf, audio[start:start+valid],
                             start+valid == len(audio))
                np.ascontiguousarray(out[3:5].transpose(1, 0, 2)).tofile(output)
    finally:
        lib.stems_free(handle)
    if dest.stat().st_size != len(audio)*16:
        raise ValueError('Incomplete reference')
    print(len(audio), flush=True)


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    for key in ('song', 'model', 'checkpoint', 'dest'):
        cli.add_argument(key, type=Path)
    reference(**vars(cli.parse_args()))
