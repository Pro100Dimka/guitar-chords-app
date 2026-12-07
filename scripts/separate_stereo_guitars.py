"""Experimental desktop separation of stable, spatially distinct sources."""

import numpy as np
from scipy import ndimage, signal

RATE = 16000
# Resolve nearby lower guitar harmonics without slowing the tracking of attacks.
FFT_SIZE = 2048
HOP = 256
OVERLAP = FFT_SIZE - HOP
BLOCK = RATE * 8
CROSSFADE = FFT_SIZE * 2


def spectrum(samples):
    return signal.stft(samples, fs=RATE, nperseg=FFT_SIZE, noverlap=OVERLAP,
                       axis=-1)


def positions(stereo):
    histogram = np.zeros(180, dtype=np.float64)
    for start in range(0, stereo.shape[1], BLOCK):
        block = stereo[:, start:start + BLOCK]
        if block.shape[1] < FFT_SIZE:
            break
        freqs, _, (left, right) = spectrum(block)
        left_magnitude, right_magnitude = abs(left), abs(right)
        energy = left_magnitude ** 2 + right_magnitude ** 2
        coherence = ((left * right.conj()).real
                     / (left_magnitude * right_magnitude + 1e-12))
        # Interchannel phase carries no spatial evidence when one side is silent.
        one_sided = (np.minimum(left_magnitude, right_magnitude)
                     <= .01 * np.maximum(left_magnitude, right_magnitude))
        selected = ((freqs[:, None] >= 85) & (freqs[:, None] <= 5000)
                    & ((coherence > .85) | one_sided)
                    & (energy > energy.max() * 1e-5))
        angles = np.arctan2(right_magnitude[selected], left_magnitude[selected])
        # Compress peak energy so loud attacks do not hide quieter positions.
        histogram += np.histogram(angles, bins=180, range=(0, np.pi / 2),
                                  weights=energy[selected] ** .75)[0]
    histogram = ndimage.gaussian_filter1d(histogram, 1.6)
    peak = histogram.max()
    if peak <= 0:
        return np.empty(0, dtype=np.float32)
    # Padding lets a hard-panned source form an endpoint peak.
    peaks, _ = signal.find_peaks(np.pad(histogram, 1), distance=12,
                                 prominence=peak * .035, height=peak * .09)
    if not 2 <= len(peaks) <= 4:
        return np.empty(0, dtype=np.float32)
    return np.deg2rad((peaks - .5) * .5).astype(np.float32)


def reconstruct(block, centers):
    _, _, (left, right) = spectrum(block)
    angles = np.arctan2(abs(right), abs(left))
    energy = abs(left) ** 2 + abs(right) ** 2
    weights = np.exp(-.5 * ((angles[None] - centers[:, None, None]) / .10) ** 2)
    weights /= np.maximum(weights.sum(axis=0), 1e-10)
    initial = weights * energy
    power = initial
    noise = .006 * np.maximum(energy, 1e-10)
    gain_l = np.cos(centers)[:, None, None]
    gain_r = np.sin(centers)[:, None, None]
    for _ in range(3):
        power = ndimage.uniform_filter(power, size=(1, 1, 3), mode="nearest")
        cov_ll = (power * gain_l ** 2).sum(axis=0) + noise
        cov_rr = (power * gain_r ** 2).sum(axis=0) + noise
        cov_lr = (power * gain_l * gain_r).sum(axis=0)
        determinant = np.maximum(cov_ll * cov_rr - cov_lr ** 2, 1e-24)
        inv_l = (cov_rr * left - cov_lr * right) / determinant
        inv_r = (cov_ll * right - cov_lr * left) / determinant
        reconstructed = power * (gain_l * inv_l + gain_r * inv_r)
        power = .2 * initial + .8 * abs(reconstructed) ** 2
    _, samples = signal.istft(reconstructed, fs=RATE, nperseg=FFT_SIZE,
                              noverlap=OVERLAP)
    return samples[:, :block.shape[1]]


def separate_stereo_guitars(stereo):
    """Return up to four synchronized signals, or [] for unresolved positions."""
    centers = positions(stereo)
    if not len(centers):
        return []
    length = stereo.shape[1]
    result = np.zeros((len(centers), length), dtype=np.float32)
    fade = np.linspace(0, 1, CROSSFADE, dtype=np.float32)
    for start in range(0, length, BLOCK - CROSSFADE):
        stop = min(length, start + BLOCK)
        chunk = reconstruct(stereo[:, start:stop], centers)
        if start:
            chunk[:, :CROSSFADE] *= fade
        if stop < length:
            chunk[:, -CROSSFADE:] *= 1 - fade
        result[:, start:stop] += chunk
        if stop == length:
            break
    return result
