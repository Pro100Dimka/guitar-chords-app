"""Desktop trial for guitar stems: validate a lead proposal independently of panning."""

import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np

RATE = 44100
HOP = 4 * 256
BLOCK = 256


def trace(x):
    # 44.1 kHz stereo or mono guitar, reduce bandwidth for pitch & attack checks.
    if x.ndim == 1:
        x = x[:, None]
    y = x[: len(x) // 4 * 4].reshape(-1, 4, x.shape[1]).mean(1)
    # Use both channels even for phase-inverted stereo.
    frames = np.lib.stride_tricks.sliding_window_view(y, 1024, axis=0)[::256]
    window = np.hanning(1024).astype('f')
    return np.concatenate(
        [
            np.linalg.norm(np.fft.rfft(frames[i : i + 512] * window)[:, :, 7:320], axis=1).astype(
                'f'
            )
            for i in range(0, len(frames), 512)
        ]
    )


def count_parts(audio, lead):
    if audio.shape != lead.shape:
        raise ValueError('Unaligned guitar tracks')
    if len(audio) < 2 * HOP * BLOCK:
        return 1, []
    a, b = trace(lead), trace(audio - lead)

    def norm(z):
        return np.sqrt((z * z).sum(1))

    al, bl = norm(a), norm(b)
    level = np.hypot(al, bl)
    floor = max(1.0e-6, np.percentile(level, 90))
    overlap = (level > floor * 0.1) & (np.minimum(al, bl) > 0.25 * level)
    similarity = (a * b).sum(1) / (al * bl + 1.0e-9)
    independent = overlap & (similarity < 0.5)

    def attacks(z):
        # Spectral flux with adjacent-bin tolerance.
        prev = z[:-2].copy()
        prev[:, 1:] = np.maximum(prev[:, 1:], z[:-2, :-1])
        prev[:, :-1] = np.maximum(prev[:, :-1], z[:-2, 1:])
        u = np.pad(norm(np.maximum(z[2:] - prev, 0)), (2, 0))
        return np.maximum(0, u - np.convolve(u, np.ones(11) / 11, 'same'))

    u, v = map(attacks, (a, b))

    def unique(u, v):
        nearby = np.lib.stride_tricks.sliding_window_view(np.pad(v, 2), 5).max(1)
        high = np.lib.stride_tricks.sliding_window_view(np.pad(u, 3), 7).max(1)
        return (u == high) & (u > 0.06 * floor) & (u > 2 * nearby) & independent

    ua, ub = unique(u, v), unique(v, u)
    # Event streams that follow the same pattern at a fixed lag are more
    # likely a delay or double. Do not use decorrelation alone as evidence.
    denom = np.linalg.norm(u) * np.linalg.norm(v) + 1.0e-9
    for lag in range(-22, 23):
        start = max(lag, 0)
        end = len(u) + min(lag, 0)
        if np.sum(u[start:end] * v[start - lag : end - lag]) / denom > 0.8:
            return 1, []
    events = []
    for i in range(0, len(a), BLOCK):
        sl = slice(i, i + BLOCK)
        if len(a[sl]) < 128:
            continue
        uniq = min(ua[sl].sum(), ub[sl].sum())
        sim = np.sum(u[sl] * v[sl]) / (np.linalg.norm(u[sl]) * np.linalg.norm(v[sl]) + 1e-9)
        events.append((independent[sl].mean(), uniq, sim))
    distinct_fraction, unique_attacks, correlation = np.array(events).T
    # Both players may accent the same beats. Require more independent
    # attacks in those windows instead of treating all synchrony as a double.
    evidence = (distinct_fraction > 0.2) & (
        ((unique_attacks >= 2) & (correlation < 0.35))
        | ((unique_attacks >= 3) & (correlation < 0.5))
    )
    confirmed = np.flatnonzero(evidence)
    if len(confirmed) < 2 or evidence.mean() < 0.15:
        return 1, []
    return 2, [int(i) * BLOCK * HOP for i in confirmed]


def export_candidate(source, candidate, folder):
    """Keep the stereo sum intact; never replace the original guitar stem."""
    import soundfile as sf

    x, rate = sf.read(source, dtype='float32', always_2d=True)
    y, other_rate = sf.read(candidate, dtype='float32', always_2d=True)
    if rate != RATE or other_rate != rate or len(x) != len(y) or x.shape[1] not in (1, 2):
        raise ValueError('Expected aligned 44.1 kHz guitar audio')
    if x.shape[1] == 1:
        y = y.mean(1, keepdims=True)
    count, starts = count_parts(x, y)
    if count == 2:
        folder.mkdir()
        for i, signal in enumerate((x - y, y), 1):
            sf.write(folder / f'Гитара {i}.wav', signal, RATE, subtype='FLOAT')
    return count, starts


def separate_if_independent(source, weights, folder):
    import soundfile as sf
    from guitar_roformer import separate

    if folder.exists():
        raise FileExistsError(folder)
    with TemporaryDirectory() as tmp:
        candidate = Path(tmp) / 'lead.wav'
        model_input = source
        # Explicit duplication avoids ffmpeg's gain change on mono upmix.
        if sf.info(source).channels == 1:
            signal, rate = sf.read(source, dtype='float32')
            model_input = Path(tmp) / 'dual.wav'
            sf.write(model_input, np.column_stack((signal, signal)), rate, subtype='FLOAT')
        separate(model_input, candidate, 'lead', weights)
        return export_candidate(source, candidate, folder)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('guitar', type=Path)
    parser.add_argument('weights', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    count, starts = separate_if_independent(args.guitar, args.weights, args.output)
    if count == 2:
        print('Две возможные партии, участков:', len(starts))
    else:
        print('Разделение не подтверждено. Сохранена исходная дорожка.')
