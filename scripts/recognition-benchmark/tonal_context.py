"""Beat-synchronous tonal evidence for the experimental guitar comparison."""

import itertools
from dataclasses import dataclass

import numpy as np
from scipy.fft import rfft
from scipy.ndimage import uniform_filter1d

NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
PCS = np.arange(12)
SCALES = np.array(
    [
        np.isin((PCS - r) % 12, steps)
        for steps in ([0, 2, 4, 5, 7, 9, 11], [0, 2, 3, 5, 7, 8, 10])
        for r in PCS
    ]
)
SHAPES = {
    "": (0, 4, 7),
    "m": (0, 3, 7),
    "5": (0, 7),
    "dim": (0, 3, 6),
    "sus2": (0, 2, 7),
    "sus4": (0, 5, 7),
    "7": (0, 4, 7, 10),
    "m7": (0, 3, 7, 10),
    "maj7": (0, 4, 7, 11),
}
LABELS = [n + s for s in SHAPES for n in NAMES]
CHORDS = np.array(
    [np.isin((PCS - r) % 12, steps) for steps in SHAPES.values() for r in PCS]
)
ROOTS = np.arange(len(CHORDS)) % 12


def spectra(mix):
    """Interpolate peaks before folding frequencies into pitch classes."""
    window = np.hanning(4096).astype("f")
    x = np.pad(mix, ((2048, 2048), (0, 0)))
    blocks = np.lib.stride_tricks.sliding_window_view(x, 4096, axis=0)[::800]
    bands = np.zeros((len(blocks), 2, 12))
    for i in range(0, len(blocks), 128):
        mag = np.linalg.norm(
            rfft(blocks[i : i + 128] * window, n=8192)[:, :, :820], axis=1
        )
        row, k = np.nonzero((mag[:, 1:-1] > mag[:, :-2]) & (mag[:, 1:-1] >= mag[:, 2:]))
        k += 1
        l, m, r = mag[row, k - 1], mag[row, k], mag[row, k + 1]
        freq = (k + 0.5 * (r - l) / np.maximum(2 * m - l - r, 1e-10)) * 16000 / 8192
        pitch = 69 + 12 * np.log2(freq / 440)
        pc = np.rint(pitch).astype(int) % 12
        weight = m**1.25 * np.exp(-3 * (pitch - np.rint(pitch)) ** 2)
        for band, (lo, hi) in enumerate(((36, 150), (100, 1500))):
            ok = (freq >= lo) & (freq < hi)
            np.add.at(bands[:, band], (i + row[ok], pc[ok]), weight[ok])
    power = bands.sum(2, keepdims=True)
    return bands / (power + 0.08 * np.percentile(power, 80, axis=0) + 1e-12), power[
        :, :, 0
    ]


def phrase_meter(count, phase, idx, bands, values):
    """A secondary stress can be beat three of a four-beat measure."""
    if count != 2 or len(idx) < 32:
        return count, phase
    frames = np.array(
        [bands[a : max(a + 1, b)].mean(0) for a, b in itertools.pairwise(idx)]
    )

    def distance(lag):
        return abs(frames[lag:] - frames[:-lag]).sum((1, 2)).mean()

    # Test for a return of harmony at a multiple of four pulses, stronger
    # than both adjacent pairs and the ordinary two-beat repetition.
    paired = distance(2)
    recurrence = any(
        distance(k) < 0.85 * min(paired, 0.5 * (distance(k - 2) + distance(k + 2)))
        for k in (4, 8, 12, 16)
        if 2 * k <= len(frames)
    )
    if not recurrence:
        # A longer chord progression need not return to the same chord
        # every four beats. Compare alternating strong beats locally instead.
        # Aggregate over four cycles to avoid counting a single fill repeatedly.
        i = np.arange(phase or 4, len(frames) - 2, 4)
        blocks = len(i) // 4
        if blocks >= 4:
            change = np.r_[0, np.linalg.norm(np.diff(frames, axis=0), axis=(1, 2))]
            pairs = change[i] - change[i + 2]
            means = np.array([group.mean() for group in np.array_split(pairs, blocks)])
            delta = means.mean()
            stress = (values[i] - values[i + 2]).mean()
            if (
                delta * stress > 0
                and abs(delta) * np.sqrt(blocks) > 2 * means.std(ddof=1)
                and abs(delta) > 0.15 * change.std()
            ):
                return 4, phase if delta > 0 else phase + 2
        return count, phase
    # Compare both strong beats within each four-pulse cycle, including
    # the different weak beats which precede them.
    means = np.array([values[j::4].mean() for j in range(4)])
    contrast = abs(means[phase] - means[phase + 2]) + abs(
        means[1 - phase] - means[3 - phase]
    )
    if contrast <= 0.15 * values.std():
        return count, phase
    return 4, max((phase, phase + 2), key=lambda j: means[j])


def meter(ticks, bands, power):
    idx = np.clip(np.rint(ticks * 20).astype(int), 0, len(power) - 1)
    amplitude = np.log1p(power / (np.median(power, axis=0) + 1e-9))
    accent = np.maximum(0, amplitude[idx] - amplitude[np.maximum(0, idx - 3)]).sum(1)
    change = abs(
        bands[np.minimum(len(power) - 1, idx + 2)] - bands[np.maximum(0, idx - 2)]
    ).sum((1, 2))
    values = accent / (accent.std() + 1e-6) + change / (change.std() + 1e-6)
    scores = []
    for count in (2, 3, 4, 5, 6, 7):
        for phase in range(count):
            strong = np.arange(len(idx)) % count == phase
            score = (values[strong].mean() - values[~strong].mean()) * np.sqrt(
                strong.sum()
            )
            scores.append((score, count, phase))
    _, count, phase = max(scores)
    return phrase_meter(count, phase, idx, bands, values)


@dataclass
class Context:
    ticks: np.ndarray
    count: int
    phase: int
    key: int
    scale: np.ndarray
    times: np.ndarray
    chords: np.ndarray
    evidence: np.ndarray

    def summary(self):
        bars = self.ticks[self.phase :: self.count]
        return {
            "bpm": round(60 / np.median(np.diff(self.ticks)), 1),
            "pulses": self.count,
            "bar_seconds": round(float(np.median(np.diff(bars))), 3),
            "key": NAMES[self.key % 12] + ("m" if self.key >= 12 else ""),
        }


def context(mix):
    from isolated_rhythm import audio_clock

    ticks = audio_clock(mix)
    if len(ticks) < 16:
        return None
    bands, power = spectra(mix)
    count, phase = meter(ticks, bands, power)
    times = np.sort(np.r_[ticks, (ticks[1:] + ticks[:-1]) / 2])
    # Rounding a final pulse up to the recording length leaves an empty window.
    starts = np.clip(np.rint(times[1:] * 20).astype(int), 0, len(bands) - 1)
    edges = np.r_[0, starts, len(bands)]
    bass, upper = np.stack(
        [bands[a : max(a + 1, b)].mean(0) for a, b in itertools.pairwise(edges)]
    ).transpose(1, 0, 2)
    hist = (upper + 0.35 * bass).mean(0)
    tonic = np.arange(24) % 12
    third = (tonic + np.repeat([4, 3], 12)) % 12
    score = (
        SCALES @ hist
        + 0.55 * hist[tonic]
        + 0.18 * hist[third]
        + 0.28 * hist[(tonic + 7) % 12]
        + 0.35 * bass.mean(0)[tonic]
    )
    key = int(score.argmax())
    scale = SCALES[key]
    local = uniform_filter1d(
        upper + 0.35 * bass, size=8 * count, axis=0, mode="nearest"
    )
    evidence = upper + 0.45 * bass
    size = CHORDS.sum(1)
    fit = (
        (evidence @ CHORDS.T) * np.sqrt(3 / size)
        + 0.52 * bass[:, ROOTS]
        + 0.2 * upper[:, ROOTS]
    )
    fit -= 0.09 * (CHORDS & ~scale).sum(1) + 0.035 * abs(size - 3)
    fit += 0.2 * (local @ CHORDS.T)
    cost = 0.25 * (ROOTS[:, None] != ROOTS) + 0.085 * (CHORDS[:, None] != CHORDS).sum(2)
    state = fit[0]
    parents = []
    for i, row in enumerate(fit[1:], 1):
        strength = (
            0.55
            if (i - 2 * phase) % (2 * count) == 0
            else (0.82 if i % 2 == 0 else 1.2)
        )
        options = state[:, None] - strength * cost
        parents.append(options.argmax(0))
        state = row + options.max(0)
    path = [int(state.argmax())]
    for parent in reversed(parents):
        path.append(int(parent[path[-1]]))
    return Context(
        ticks, count, phase, key, scale, times, np.array(path[::-1]), evidence
    )


def harmonize(keys, score, time, ctx):
    """Choose a compatible subset of one attack. Never manufacture missing pitches."""
    if len(keys) < 2 or ctx is None:
        return keys
    idx = np.clip(
        np.searchsorted(ctx.times, time + 0.035, side="right") - 1,
        0,
        len(ctx.times) - 1,
    )
    pc = (np.array(keys) + 21) % 12
    strength = score[keys] / score[keys].max()
    observed = np.zeros(12)
    np.maximum.at(observed, pc, strength)
    # Fit the detected voices together. Prefer the current chord, but a distinct
    # guitar voicing can override it when present in the recording.
    current = CHORDS[ctx.chords[idx]]
    support = ctx.evidence[idx]
    size = CHORDS.sum(1)
    weight = observed + 0.44 * current + 0.22 * ctx.scale + support
    fit = CHORDS @ weight - 0.38 * size + 0.16 * observed[ROOTS]
    fit -= 0.22 * (CHORDS & ~ctx.scale).sum(1)
    fit += 0.36 * (np.arange(len(CHORDS)) == ctx.chords[idx])
    allowed = CHORDS[fit.argmax()]
    priority = (
        strength
        + 0.36 * current[pc]
        + 0.18 * ctx.scale[pc]
        + 0.2 * support[pc]
        + 0.3 * allowed[pc]
    )
    keep = []
    for i in np.argsort(-priority):
        p = pc[i]
        if keep:
            if not allowed[p] and not (current[p] and strength[i] > 0.78):
                continue
            if (
                not ctx.scale[p]
                and not current[p]
                and strength[i] < 0.85
                and support[p] < 0.15
            ):
                continue
            if any(
                (p - pc[j]) % 12 in (1, 11) and not (current[p] and current[pc[j]])
                for j in keep
            ):
                continue
            # Octave doubling is valid, but a weak upper partial needs local support.
            if (
                strength[i] < 0.65
                and support[p] < 0.14
                and any(keys[i] - keys[j] in (12, 19, 24, 28, 31) for j in keep)
            ):
                continue
        keep.append(i)
    return [keys[j] for j in sorted(keep)]
