"""Preview strong attacks from a stereo guitar WAV, without decoding pitches."""
import argparse
import subprocess
from pathlib import Path

import numpy as np
from scipy.ndimage import maximum_filter1d, uniform_filter1d, gaussian_filter1d
from scipy.signal import find_peaks


def pulse_support(curve):
    """Overlapping local autocorrelations. Reinforce actual attacks only."""
    support = np.zeros(len(curve))
    weights = np.zeros(len(curve))
    for center in range(0, len(curve) + 100, 100):
        start, stop = max(0, center - 300), min(len(curve), center + 300)
        window = np.maximum(0, 1 - abs(np.arange(start, stop) - center) / 300)
        x = curve[start:stop]
        y = (x - x.mean()) * window
        corr = np.correlate(y, y, mode='full')[len(y)-1:]
        if len(corr) <= 25 or corr[0] < 1e-10:
            continue
        corr /= corr[0]
        lags = find_peaks(corr, height=.12)[0]
        lags = lags[(lags >= 24) & (lags <= 120)]
        if not len(lags):
            continue
        lag = lags[corr[lags].argmax()]
        nearby = maximum_filter1d(x, 7)
        votes = np.zeros_like(x)
        votes[lag:] += nearby[:-lag]
        votes[:-lag] += nearby[lag:]
        support[start:stop] += window * corr[lag] * votes / (2 * x.max() + 1e-8)
        weights[start:stop] += window
    return support / np.maximum(weights, 1e-8)


def accents(stereo, activation):
    # One common envelope at 100 Hz. Suppress steady partials and vibrato.
    n = len(activation)
    if n < 5:
        return []
    flux = np.zeros(n)
    spread = np.zeros(n)
    frames = np.lib.stride_tricks.sliding_window_view(
        np.pad(stereo, ((256, 256), (0, 0))), 512, axis=0)[::160]
    hann = np.hanning(512).astype('f')
    for a in range(3, n, 512):
        b = min(n, a+512)
        spec = np.abs(np.fft.rfft(frames[a-3:b] * hann, axis=-1))[:, :, 2:194]
        mag = np.sqrt((spec**2).mean(axis=1))
        prev = maximum_filter1d(mag[:-3], 3, axis=1)
        rise = np.sqrt(np.maximum(mag[3:] - prev, 0))
        bands = rise.reshape(-1, 12, 16).sum(axis=2)
        flux[a:b] = rise.sum(axis=1)
        spread[a:b] = flux[a:b]**2 / (np.sum(bands**2, axis=1) + 1e-9)
    flux = gaussian_filter1d(flux, 1)
    reference = np.quantile(flux, .95)
    reference = max(reference, .05 * flux.max())
    if reference < 1e-7:
        return []
    floor = uniform_filter1d(flux, 51)
    change = np.maximum(0, flux - floor)
    # Normalize the primary accents against the local dynamic range.
    scale = uniform_filter1d(maximum_filter1d(change, 51), 201)
    level = change / (scale + .045 * reference)
    score = level * (1 + pulse_support(level))
    peaks = find_peaks(score, height=.65, prominence=.45, distance=8)[0]
    stroke = maximum_filter1d(activation[:, :2].max(axis=1), 9)
    # Look beyond the pick noise. A single ringing string often has most
    # of its energy concentrated in a few narrow bands even after a loud hit.
    widths = []
    for j in peaks:
        block = stereo[j*160+320:j*160+1600]
        if len(block) < 640:
            widths.append(0.)
            continue
        spec = np.fft.rfft(block * np.hanning(len(block))[:, None], n=1280, axis=0)
        energy = (abs(spec[4:120])**2).sum(axis=1)
        widths.append(energy.sum()**2 / (np.sum(energy**2) + 1e-15))
    result = []
    for i, j in enumerate(peaks):
        # A strong onset isn't evidence of a second, simultaneous pick.
        # Use breadth and decay of the attack in addition to stroke confidence.
        tail = change[j+1:j+5].sum() / (4 * change[j] + 1e-9)
        a, b = peaks.searchsorted([j-75, j+76])
        width = .65*widths[i] + .35*np.median(widths[a:b])
        sweep = stroke[j] >= .45 and width >= 8 and (spread[j] >= 5 or tail >= .45)
        result.append((int(j), bool(sweep)))
    return result


def render(src, prefix, events):
    rate = 44100
    data = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(src),
                                    '-ac', '2', '-ar', str(rate), '-f', 'f32le', '-'])
    guitar = np.frombuffer(data, '<f4').reshape(-1, 2)
    clicks = np.zeros_like(guitar)
    u = np.arange(round(.08 * rate)) / rate
    for sweep, f in [(True, 540), (False, 1200)]:
        tone = (np.sin(2*np.pi*f*u) + .32*np.sin(2*np.pi*1.73*f*u))*np.exp(-u*72)*(1-np.exp(-u*3500))
        for frame, is_sweep in events:
            if sweep == is_sweep:
                j = frame * (rate // 100)
                block = clicks[j:j+len(tone)]
                block[:] = tone[:len(block), None]
    backing = guitar * (.12 / max(1e-6, np.sqrt(np.mean(guitar**2))))
    for suffix, track in [('clicks', clicks), ('guitar', .46*clicks + backing)]:
        path = prefix.with_name(prefix.name + '-' + suffix + '.mp3')
        samples = .88 * track / max(1., float(abs(track).max()))
        subprocess.run(['ffmpeg', '-v', 'error', '-n', '-f', 'f32le', '-ar', str(rate),
                        '-ac', '2', '-i', '-', '-b:a', '192k', str(path)],
                       input=samples.astype('<f4').tobytes(), check=True)


if __name__ == '__main__':
    import sys
    import torch
    import strum_detector
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'stems'))
    from observations import pcm

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('guitar', type=Path)
    parser.add_argument('prefix', type=Path)
    args = parser.parse_args()
    mono, stereo = pcm(args.guitar, keep_stereo=True)
    detect = strum_detector.detector(Path.home()/'.cache/freetune-stems/pc-ensemble-v1/strum.ckpt',
                                     'cuda' if torch.cuda.is_available() else 'cpu', chords=False)
    events = accents(stereo, detect(mono))
    print('Strong attacks:', len(events), 'possible strums:', sum(s for _, s in events))
    render(args.guitar, args.prefix, events)
