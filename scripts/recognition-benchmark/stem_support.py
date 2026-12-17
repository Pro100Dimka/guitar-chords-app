"""Check disputed onsets against sibling stems, without mixing their audio into the guitar."""

import numpy as np
from fretboard import RATE
from observations import pcm


def wide_audio(raw, folder, size):
    """Experimental pitch evidence only. Never feed this bus to the rhythm detector."""
    paths = [raw, folder / 'Прочие звуки.wav', folder / 'Фортепиано.wav']
    if not all(path.is_file() for path in paths):
        return None
    total = np.zeros((size, 2), dtype=np.float32)
    for path in paths:
        data = pcm(path, keep_stereo=True)[1]
        if len(data) != size:
            return None
        total += data
    return total


def companion_audio(song, folder, size):
    # All tracks must be decoded from the same time origin.
    def read(path):
        data = pcm(path, keep_stereo=True)[1]
        return data if abs(len(data) - size) <= 2 else None

    siblings = [
        folder / name
        for name in ('Прочие звуки.wav', 'Фортепиано.wav')
        if (folder / name).is_file()
    ]
    if not siblings:
        return
    mix = read(song)
    if mix is None:
        return
    yield mix
    for path in siblings:
        audio = read(path)
        if audio is not None:
            yield audio


def analyze(st, times):
    notes = np.arange(45, 84)
    bins = np.rint(
        440 * 2.0 ** ((notes - 69) / 12)[:, None] * np.arange(1, 6) * 8192 / RATE
    ).astype(int)

    def fft(t):
        k = round(t * RATE)
        block = st[max(0, k) : max(0, k + 2048)]
        if len(block) < 800:
            return np.zeros((*bins.shape, 2), complex), np.zeros_like(bins, float)
        f = np.fft.rfft(block * np.hanning(len(block))[:, None], 8192, axis=0)
        mag = np.linalg.norm(f, axis=1)
        peaks = np.maximum(0, mag[bins] - 0.5 * (mag[bins - 6] + mag[bins + 6]))
        return f[bins], peaks

    after, mag = map(np.array, zip(*(fft(t) for t in times)))
    before = np.array([fft(t - 0.12)[1] for t in times])
    return after, mag, before


def sim(a, b):
    return (a * b.conj()).real.sum(-1) / (
        np.linalg.norm(a, axis=-1) * np.linalg.norm(b, axis=-1) + 1e-9
    )


def recover(frames, stereo, times, audio):
    """Credit only recurring co-phased attacks tied to a guitar partial."""
    iterator = iter(audio)
    original = next(iterator, None)
    if original is None:
        return {}
    slots = np.concatenate([np.arange(a, b) for a, b, *_ in frames])
    grid = times[slots]
    ref, r, r0 = analyze(original, grid)
    gf, g, g0 = analyze(stereo, grid)
    anchor = (
        (sim(gf, ref)[:, :, 0] > 0.65)
        & (g[:, :, 0] > 1.4 * g0[:, :, 0])
        & (g[:, :, 0] > 0.12 * g[:, :, 0].max(1, keepdims=True))
    )
    # Do not reward a harmonic already explained by a concurrent lower tone.
    credit = np.zeros_like(anchor, dtype=bool)
    for sibling in iterator:
        f, m, pre = analyze(sibling, grid)
        phase = sim(f, ref)
        strong = (m > 0.04 * m.max(axis=1, keepdims=True)) & (
            r > 0.04 * r.max(axis=1, keepdims=True)
        )
        rising = (phase > 0.75) & (m > 1.4 * pre) & (r > 1.4 * r0) & strong
        valid = rising[:, :, 0] & rising[:, :, 1:].any(2)
        valid[:, 12:] &= ~valid[:, :-12].copy()
        split = np.split(valid, np.cumsum([b - a for a, b, *_ in frames])[:-1])
        anchored = np.split(anchor, np.cumsum([b - a for a, b, *_ in frames])[:-1])
        start = 0
        for a, b, *_ in frames:
            peers = [
                j
                for j, (c, d, *_) in enumerate(frames)
                if d - c == b - a and abs(c - a) <= 8 * (b - a)
            ]
            repeat = np.sum([split[j] for j in peers], axis=0) >= 2
            linked = np.any([split[j] & anchored[j] for j in peers], axis=0)
            credit[start : start + b - a] = np.maximum(
                credit[start : start + b - a], repeat & linked & valid[start : start + b - a]
            )
            start += b - a

    # Only unambiguous local alternatives are eligible. Never copy a pitch to
    # a repetition without the same evidence or generate an extra stroke.
    return {
        int(slot): int(np.argmax(row)) + 45 for slot, row in zip(slots, credit) if row.sum() == 1
    }
