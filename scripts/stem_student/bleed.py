"""Estimate vocal residual and attack retention against two aligned teacher buses."""
import argparse
import json
from pathlib import Path

import numpy as np
from separate import read_stem

SIZE, HOP = 2048, 512


def metrics(reference, candidate):
    if len(reference) != len(candidate) or len(candidate) < SIZE:
        raise ValueError('Mismatched or incomplete recording')
    window = np.hanning(SIZE).astype('f')
    def spectrum(audio):
        frames = np.lib.stride_tricks.sliding_window_view(audio, SIZE, axis=0)[::HOP]
        return np.fft.rfft(frames*window, axis=-1)[:, :, 4:240]

    def power(z):
        return (z.real**2+z.imag**2).sum(axis=1)

    vocal = guitar = copy = original = estimated = error = 0.
    shared = np.zeros((3, 3), dtype='d')
    flux = []
    # Match all frames from sample zero; include the trailing partial window.
    for start in range(0, len(candidate), HOP*96):
        stop = start+HOP*95+SIZE
        frames = np.concatenate((reference[start:stop], candidate[start:stop, None]), axis=1)
        if stop > len(candidate):
            count = (len(candidate)-start+HOP-1)//HOP
            frames = np.pad(frames, ((0, (count-1)*HOP+SIZE-len(frames)), (0, 0), (0, 0)))
        v, g, y = [spectrum(frames[:, j]) for j in range(3)]
        pv, pg, py = map(power, (v, g, y))
        voice = pv > 10*pg
        strings = pg > 10*pv
        # Simultaneous voice and guitar. Fit both at once so that residual
        # voice is not counted as retained guitar in the overlapping bins.
        together = ~(voice | strings)
        values = np.stack([z.transpose(0, 2, 1)[together] for z in (v, g, y)])
        flat = np.ascontiguousarray(values).view(values.real.dtype).reshape(3, -1)
        shared += flat @ flat.T
        vocal += pv[voice].sum(dtype='d')
        copy += ((y-g)*v.conj()).real.sum(1)[voice].sum(dtype='d')
        guitar += pg[strings].sum(dtype='d')
        estimated += py[strings].sum(dtype='d')
        flux.append((np.sqrt(pg), np.sqrt(py)))
        ref = reference[start:start+HOP*96, 1]
        diff = candidate[start:start+len(ref)]-ref
        original += (ref*ref).sum(dtype='d')
        error += (diff*diff).sum(dtype='d')
    def attacks(values):
        return np.maximum(0, np.diff(np.concatenate(values), axis=0)).sum(1)
    a, b = map(attacks, zip(*flux))
    def cosine(a, b):
        d = np.linalg.norm(a)*np.linalg.norm(b)
        return float((a@b)/d) if d else None
    # Continuous spectral flux similarity, not a count of correctly played notes.
    gains = (np.linalg.solve(shared[:2, :2], shared[:2, 2])
             if np.linalg.cond(shared[:2, :2]) < 1e8 else (None, None))
    return dict(samples=len(candidate), vocal_projection=float(copy/vocal) if vocal else None,
                overlapping_voice=gains[0], overlapping_guitar=gains[1],
                guitar_rms_ratio=float(np.sqrt(estimated/guitar)) if guitar else None,
                flux_cosine=cosine(a, b),
                snr_db=float(10*np.log10(original/max(error, 1e-30))) if original else None)


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('reference', type=Path)
    cli.add_argument('files', type=Path, nargs='+')
    args = cli.parse_args()
    ref = np.memmap(args.reference, 'f', 'r').reshape(-1, 2, 2)
    print(json.dumps({p.name: metrics(ref, read_stem(p)) for p in args.files},
                     indent=2, allow_nan=False))
