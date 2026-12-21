"""Shape the audition using the same measured gestures as the score."""

import numpy as np
from scipy.signal import lfilter

RATE = 16000


def align_pick(sample, rate):
    """Keep a short pick lead-in before the first sustained string vibration."""
    width = max(1, round(rate * 0.002))
    count = min(len(sample), rate // 10) // width
    if count < 4:
        return sample
    frames = sample[: count * width].reshape(count, width)
    power = np.mean(frames.astype(float) ** 2, axis=1)
    # Ignore isolated contact noise. The reference belongs to this string.
    steady = np.minimum(power[:-1], power[1:])
    hits = np.flatnonzero(steady > 0.04 * steady.max())
    if not len(hits) or hits[0] <= 1:
        return sample
    start = (hits[0] - 1) * width
    result = sample[start:].copy()
    result[:width] *= np.sin(np.linspace(0, np.pi / 2, width)) ** 2
    return result


def lead_sustain(sound, source):
    """Match slow decay to a separately tracked string, preserving pick attack."""
    from scipy.ndimage import uniform_filter1d

    width = RATE // 10
    if len(sound) != len(source) or len(sound) < 2 * width:
        return sound

    def level(signal):
        return np.sqrt(
            np.maximum(0, uniform_filter1d(signal.astype(float) ** 2, width))
        )

    played, heard = level(sound), level(source)
    a, b = played[:width].max(), heard[:width].max()
    if min(a, b) <= 1e-8:
        return sound
    # Do not lift an exhausted sample, or turn a later attack into a swell.
    target = np.minimum(heard / b, 1.0)
    gain = np.clip(target / np.maximum(played / a, 0.05), 1, 4)
    gain = uniform_filter1d(gain, width)
    fade = np.clip(np.arange(len(sound)) / width - 1, 0, 1)
    return sound * (1 + fade * (gain - 1))


def follow_decay(sound, source, pitch):
    """Attenuate a short sampled string only when its partials fade in the recording."""
    if len(sound) != len(source) or not RATE * 0.09 <= len(sound) <= RATE * 0.32:
        return sound
    # A partial may vanish through beating or a change of timbre while
    # the note keeps ringing. Bound the correction by the total energy drop.
    n = len(sound) // 3
    a, b = np.dot(source[:n], source[:n]), np.dot(source[-n:], source[-n:])
    if a <= 0 or b >= a:
        return sound
    c, d = np.dot(sound[:n], sound[:n]), np.dot(sound[-n:], sound[-n:])
    if c <= 0 or d <= 0:
        return sound
    limit = np.sqrt((b / a) * (c / d))
    if limit >= 0.9:
        return sound
    # Compare the same three windows on the recording and the resampled
    # string. A neighbouring instrument can dominate the broadband level.
    width = min(len(sound) // 3, 1024)
    middle = (len(sound) - width) // 2
    starts = np.array([0, middle, len(sound) - width])
    frames = np.stack((source, sound))[:, starts[:, None] + np.arange(width)]
    spectrum = abs(np.fft.rfft(frames * np.hanning(width), 2048))
    freq = 440 * 2 ** ((pitch - 69) / 12)
    bins = np.rint(freq * np.arange(1, 5) * 2048 / RATE).astype(int)
    bins = bins[(bins > 1) & (bins < spectrum.shape[-1] - 1)]
    if not len(bins):
        return sound
    peaks = spectrum[:, :, bins[:, None] + np.arange(-1, 2)].max(-1)
    level = np.linalg.norm(peaks, axis=-1)
    if np.any(level[:, 0] <= 0.5 * spectrum[:, 0].max(-1)):
        return sound
    heard, played = level / level[:, :1]
    if heard[2] >= 0.65 or heard[2] > heard[1] or heard[1] > 1.15:
        return sound
    gain = np.clip(heard / np.maximum(played, 1e-8), max(0.15, limit), 1.0)
    if gain[2] >= 0.9:
        return sound
    gain[1] = max(gain[1], gain[2])
    return sound * np.interp(np.arange(len(sound)), starts + width / 2, gain)


def string_decay(clip, pitches):
    """Compare early and late harmonic power, independently for each pitch."""
    n = min(len(clip) // 3, 1024)
    if n < 320:
        return None
    frames = np.stack((clip[:n], clip[-n:]))
    mag = abs(np.fft.rfft(frames * np.hanning(n), 2048))
    f = 440 * 2 ** ((np.asarray(pitches) - 69) / 12)
    bins = np.rint(f[:, None] * np.arange(1, 5) * 2048 / RATE).astype(int)
    peaks = mag[:, bins[:, :, None] + np.arange(-1, 2)].max(-1)
    energy = (peaks**2).sum(-1)
    strong = energy[0] > 0.04 * mag[0].max() ** 2
    if not strong.any():
        return None
    ratios = energy[1, strong] / np.maximum(energy[0, strong], 1e-15)
    return float(np.median(ratios))


def playback_positions(j, step, curve):
    if curve is None or len(curve) < 2:
        return j * step
    # Contour samples correspond to the centres of 80 ms analysis windows.
    semitones = np.interp(j, 640 + 240 * np.arange(len(curve)), curve)
    increments = step * 2 ** (semitones / 12)
    return np.cumsum(increments) - increments


def articulate(sound, marks, pitch):
    if "Dead" in marks:
        # Pick contact only. Remove the pitched tail and low resonance.
        sound = lfilter([1.0, -1.0], [1.0, -0.55], sound)
        sound *= np.exp(-np.arange(len(sound)) / (RATE * 0.014))
    elif "PM" in marks:
        # Preserve the pick transient, then damp the bright overtones.
        j = np.arange(len(sound))
        cutoff = min(2800, 4 * 440 * 2 ** ((pitch - 69) / 12))
        a = np.exp(-2 * np.pi * cutoff / RATE)
        dark = lfilter([1 - a], [1.0, -a], sound)
        sound = dark + (sound - dark) * np.exp(-j / (RATE * 0.012))
        sound *= np.exp(-j / (RATE * 0.090))
    elif "Staccato" in marks:
        sound = sound * np.clip(
            (0.78 * len(sound) - np.arange(len(sound))) / min(100, 0.12 * len(sound)),
            0,
            1,
        )
    return sound * (1.17 if "Accent" in marks else 1.0)
