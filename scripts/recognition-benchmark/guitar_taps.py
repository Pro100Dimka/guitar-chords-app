"""Render the transients of a guitar WAV as unquantized wooden taps."""
import subprocess
from pathlib import Path

import numpy as np
from scipy.ndimage import gaussian_filter1d, maximum_filter1d, uniform_filter1d
from scipy.signal import find_peaks


def transients(x):
    # Stereo energy without phase cancellation. One frame every 4 ms at 16 kHz.
    windows = np.lib.stride_tricks.sliding_window_view(
        np.pad(x, ((192, 192), (0, 0))), 384, axis=0)[::64]
    w = np.hanning(384).astype('f')
    curve = np.zeros(len(windows))
    for a in range(0, len(curve), 1024):
        b = min(len(curve), a+1024)
        z = windows[max(0, a-10):b] * w
        mag = np.linalg.norm(np.fft.rfft(z, axis=-1)[:, :, 2:146], axis=1)
        if a == 0:
            mag = np.pad(mag, ((10,0),(0,0)))
        floor = maximum_filter1d(mag, 3, axis=1)
        before = np.maximum(floor[:-10], floor[5:-5])
        rise = np.maximum(0, mag[10:] - before)
        curve[a:b] = np.sqrt(np.sum(rise, axis=1))
    curve = gaussian_filter1d(curve, 1.6)
    baseline = uniform_filter1d(curve, 41)
    peaks = np.maximum(0., curve - baseline)
    if peaks.max() == 0:
        return []
    # Remove low-level ringing. Never insert a tap in a gap.
    scale = uniform_filter1d(maximum_filter1d(peaks, 61), 251)
    ref = max(np.quantile(peaks, .985), .08*peaks.max())
    hits = find_peaks(peaks, height=.28*scale+.07*ref,
                      prominence=.18*scale+.06*ref, distance=15)[0]
    return [(int(i)*.004, min(1., float(peaks[i]/ref)**.8)) for i in hits]


def loudest(guitar, events, fraction):
    """Rank existing attacks by stereo RMS over their first 50 ms, song-wide."""
    if not 0 < fraction <= 1:
        raise ValueError('Expected a fraction in (0, 1]')
    if not events:
        return []
    levels = []
    for t, _ in events:
        start = round(t * 16000)
        block = guitar[start:start+800]
        levels.append(float(np.sqrt(np.mean(block**2))) if block.size else 0.)
    count = max(1, round(len(events)*fraction))
    indices = sorted(np.argsort(-np.asarray(levels), kind='stable')[:count])
    peak = max(levels)
    return [(events[i][0], levels[i]/peak) for i in indices if levels[i] > 0]


def render(src, dest, *, top_percent=None, events=None):
    raw = subprocess.check_output(['ffmpeg','-v','error','-i',str(src),'-ar','16000',
                                   '-ac','2','-f','f32le','-'])
    guitar = np.frombuffer(raw,'<f4').reshape(-1,2)
    if events is None:
        events = transients(guitar)
    if top_percent is not None:
        events = loudest(guitar, events, top_percent/100)
    sr = 44100
    out = np.zeros(round(len(guitar)*sr/16000), dtype='f')
    u = np.arange(round(.085*sr))/sr
    tap = (np.sin(2*np.pi*315*u)*np.exp(-65*u)
           + .58*np.sin(2*np.pi*740*u)*np.exp(-95*u)
           + .29*np.sin(2*np.pi*1530*u)*np.exp(-145*u)
           + .28*np.random.default_rng(0).normal(size=len(u))*np.exp(-350*u))
    tap *= 1-np.exp(-u*4300)
    tap *= .85/np.max(abs(tap))
    for t, gain in events:
        j = round(t*sr)
        segment = out[j:j+len(tap)]
        segment += gain*tap[:len(segment)]
    subprocess.run(['ffmpeg','-v','error','-n','-f','f32le','-ar',str(sr),'-ac','1','-i','-',
                    '-b:a','128k',str(dest)],input=out.tobytes(),check=True)
    print(dest,len(events),len(out)/sr,flush=True)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    parser.add_argument('--top-percent', type=float)
    args = parser.parse_args()
    render(args.source, args.destination, top_percent=args.top_percent)
