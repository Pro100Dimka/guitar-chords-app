"""Export complete aligned stereo comparison WAVs without per-file normalization."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
import wave

import numpy as np

from compare import render
from examples import RATE, decode, library, session, windows
from separate import pack_pcm24


def save(path, chunks, length):
    count = clipped = 0
    with path.open('xb') as target, wave.open(target, 'wb') as stream:
        stream.setparams((2, 3, RATE, length, 'NONE', 'NONE'))
        for frames in chunks:
            if frames.shape[1] != 2 or not np.isfinite(frames).all():
                raise ValueError('Invalid audio')
            pcm = np.rint(frames*8388608)
            clipped += int(np.count_nonzero((pcm < -8388608) | (pcm > 8388607)))
            stream.writeframesraw(pack_pcm24(np.clip(pcm, -8388608, 8388607).astype('<i4')))
            count += len(frames)
    if count != length:
        raise ValueError('Incomplete recording')
    print(path.name, count, 'clipped samples', clipped, flush=True)


def export(song, model, target):
    if model is None:
        # MP3 decoding can produce values outside the integer PCM range.
        subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-n', '-i', str(song),
                        '-map', '0:a:0', '-ac', '2', '-ar', str(RATE), '-c:a', 'pcm_f32le',
                        '-map_metadata', '-1', str(target)], check=True)
        return
    audio = decode(song)
    lib, net = library(), session(model)
    handle = lib.stems_new()
    try:
        with ThreadPoolExecutor(3) as pool:
            def guitar():
                for start, buf, valid in windows(audio, lib.stems_stride()):
                    out = render(lib, handle, net, pool, buf, audio[start:start+valid],
                                 start+valid == len(audio))
                    yield out[4]
            save(target, guitar(), len(audio))
    finally:
        lib.stems_free(handle)


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('song', type=Path)
    cli.add_argument('target', type=Path)
    cli.add_argument('--model', type=Path)
    args = cli.parse_args()
    export(args.song, args.model, args.target)
