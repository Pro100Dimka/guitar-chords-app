"""Check missing or masked attacks against each guitar before fingering."""

from dataclasses import dataclass

import numpy as np
from metrical_score import attack_beats, subdivision
from note_comparison import releases
from playable_preview import Attack
from scipy.ndimage import maximum_filter1d


@dataclass(frozen=True)
class Tone:
    time: float
    pitch: int
    source: int
    onset: float
    activity: float
    level: float
    bar: int

    @property
    def confidence(self):
        return self.onset * self.activity * np.sqrt(self.level)


def prominence(wave, time, pitch):
    """Compare fundamental with adjacent frequencies and with its previous level."""
    start = round(time * 16000)
    size = 1920
    if start < 0 or start + size > len(wave):
        return 0.0, 0.0
    center = round(440 * 2 ** ((pitch - 69) / 12) * 4096 / 16000)
    window = np.hanning(size)
    y = np.abs(np.fft.rfft(wave[start : start + size] * window, 4096))
    amp = y[center - 2 : center + 3].max()
    if amp <= max(y[center - 4], y[center + 4], np.median(y[16:620]) * 3):
        return 0.0, 0.0
    prior = 0.0
    if start >= size:
        z = np.abs(np.fft.rfft(wave[start - size : start] * window, 4096))
        prior = z[center - 2 : center + 3].max()
    return float(amp / (y[15:650].max() + 1e-10)), float(amp / (prior + 1e-10))


def scan(layer, src, axis, width):
    if "continuous" not in layer or not len(layer["time"]):
        return
    a = layer["continuous"]
    f = layer["frame"]
    i, j = np.where((a >= 0.22) & (a == maximum_filter1d(a, 9, axis=0)))
    ok = (
        (i >= 7)
        & (i + 12 < len(f))
        & (j >= 26)
        & (j <= 67)
        & (i / 100 >= axis[0])
        & (i / 100 < axis[-1])
    )
    i, j = i[ok], j[ok]
    after = np.mean([f[i + k, j] for k in range(2, 10)], axis=0)
    before = np.mean([f[i - k, j] for k in range(2, 7)], axis=0)
    mask = (after > 0.56) & ((after - before > 0.27) | (a[i, j] > 0.45))
    pulse = np.interp(i[mask] / 100, axis, np.arange(len(axis)))
    for k, key, v, b in zip(
        i[mask], j[mask], after[mask], attack_beats(pulse, axis) // width, strict=True
    ):
        t = float(k / 100)
        p = int(key + 21)
        level, gain = prominence(layer["waveform"], t, p)
        if level < 0.12 or gain < 1.28:
            continue
        # Require a distinct pitch attack, not the top string of a newly struck chord.
        active = a[k - 3 : k + 4].max(0)
        if a[k, key] < 0.55 * active.max() or (
            np.sum((active > 0.28) & (f[k + 5] > 0.55)) >= 3
            and (gain < 2.5 or level < 0.4 or key + 21 < 57 or a[k, key] < 0.5)
        ):
            continue
        yield Tone(t, p, src, float(a[k, key]), float(v), level, int(b))


def fits_grid(time, busy, axis):
    """Do not displace a written attack to squeeze in a weak new note."""
    beat = int(attack_beats(np.interp(time, axis, np.arange(len(axis))), axis))
    start = axis[beat]
    span = axis[beat + 1] - start
    if span <= 0:
        return False
    phase = (np.asarray(busy) - start) / span
    points = np.sort(phase[(phase >= -0.09) & (phase < 0.91)])
    if not len(points):
        return True
    if len(points) >= 16:
        return False
    count, old = subdivision(points.tolist())
    pos = int(np.searchsorted(points, (time - start) / span))
    trial = np.insert(points, pos, (time - start) / span)
    divisions, new = subdivision(trial.tolist())
    slots = np.asarray(new) / divisions
    return (
        abs(slots[pos] - trial[pos]) * span < 0.055
        and np.max(abs(np.delete(slots, pos) - np.asarray(old) / count)) * span < 0.045
    )


def refine(rows, rhythm, main, layers, axis, width, secondary):
    if not main:
        return
    times = np.array([n[0] for n in main])
    ends = np.array([n[1] for n in main])
    keys = np.array([n[2] for n in main])
    occupied = np.array([g.time for g, _, _ in rhythm])
    anchors = [
        (g.time, n[2], src) for g, src, _ in rows if len(g.notes) == 1 for n in g.notes
    ]
    options = []
    for src, layer in enumerate(layers):
        for tone in scan(layer, src, axis, width):
            t, p = tone.time, tone.pitch
            if not 0 <= tone.bar < len(secondary) or secondary[tone.bar] not in (
                "rest",
                "pick",
            ):
                continue
            if np.any(abs(occupied - t) < 0.095):
                continue
            sounding = keys[(times < t + 0.075) & (ends > t - 0.03)]
            if p in sounding or (len(sounding) and p < min(sounding)):
                continue
            if any(p - k in (12, 19, 24) for k in sounding) and tone.level < 0.38:
                continue
            options.append(tone)
    # A new line must be audible over an independently played part.
    # Reject a lone upper pitch and block chord attacks.
    simultaneous = []
    for q in options:
        sounding = keys[(times < q.time + 0.055) & (ends > q.time - 0.025)]
        if len(sounding) and q.pitch > min(sounding) + 4 and q.confidence > 0.18:
            simultaneous.append(q)
    proposed = []
    # Freeze the anchors: added notes cannot cause a chain of further additions.
    for tone in sorted(options, key=lambda r: -r.confidence):
        t, p, src = tone.time, tone.pitch, tone.source
        near = [
            (a, k)
            for a, k, s in anchors
            if s == src and 0.08 < abs(t - a) < 1.5 and abs(p - k) <= 9
        ]
        bridge = any(a < t for a, _ in near) and any(a > t for a, _ in near)
        neighbours = [
            q
            for q in options
            if q.source == src
            and 0.09 < abs(t - q.time) < 0.8
            and 0 < abs(p - q.pitch) <= 7
        ]
        independent = [
            r
            for r in simultaneous
            if r.source == src
            and 0.085 < abs(t - r.time) < 1.25
            and abs(p - r.pitch) <= 9
        ]
        phrase = (
            tone in simultaneous
            and len(independent) >= 2
            and len({p, *(r.pitch for r in independent)}) >= 3
            and any(
                abs(a.time - b.time) > 0.15 for a in independent for b in independent
            )
        )
        if not (
            bridge
            or phrase
            or (
                near
                and neighbours
                and tone.confidence > 0.16
                and min(abs(t - a) for a, _ in near) < 0.65
            )
        ):
            continue
        layer = layers[src]
        if any(abs(g.time - t) < 0.08 for g, _, _, _ in proposed):
            continue
        close = [g for g, _, _ in rows if abs(g.time - t) < 0.08]
        # Do not split a bent or sliding string when the backing chord
        # is re-attacked. Protect nearby attacks before the 55 ms
        # deduplication and the beat subdivision are applied.
        if not close and any(abs(g.time - t) < 0.105 for g, _, _ in rows):
            continue
        if any(
            g.time < t
            and any(abs(note[2] - p) == 1 and note[1] > t + 0.04 for note in g.notes)
            and layer["continuous"][round(t * 100), p - 21]
            < layer["continuous"][round(t * 100)].max()
            for g, _, _ in rows
        ):
            continue
        owner = None
        if close:
            if len(close) != 1 or len(close[0].notes) != 1:
                continue
            owner = close[0]
            old = owner.notes[0][2]
            if (
                old == p
                or not bridge
                or tone.confidence < 0.32
                or abs(owner.time - t) > 0.05
            ):
                continue
            if not any(g is owner and source == src for g, source, _ in rows):
                continue
            strength, _ = prominence(layer["waveform"], owner.time, old)
            if strength > 0.09 or layer["frame"][round(t * 100) + 5, old - 21] > 0.36:
                continue
            t = owner.time
        j = int(np.argmin(abs(layer["time"] - t)))
        notes = releases(
            [(t, p, 0.35 + 0.45 * tone.onset)], layer["frame"], layer["offset"]
        )
        if not notes or notes[0][1] - t < 0.065:
            continue
        score = np.zeros(88)
        score[p - 21] = tone.onset
        if owner is not None:
            owner.notes = notes
            owner.score = score
        else:
            busy = [g.time for g, _, _ in rows + rhythm] + [
                g.time for g, _, _, _ in proposed
            ]
            if not fits_grid(t, busy, axis):
                continue
            proposed.append((Attack(t, score, score, score, notes), src, j, tone.bar))
    for g, src, j, bar in proposed:
        # If competition for a slot removed the other notes of a phrase,
        # never leave the last spectral candidate alone on an empty staff.
        if not any(abs(g.time - a) < 1.5 for a, _, _ in anchors) and not any(
            other is not g and source == src and abs(other.time - g.time) < 1.25
            for other, source, _, _ in proposed
        ):
            continue
        rows.append((g, src, j))
        secondary[bar] = "pick"
    rows.sort(key=lambda r: r[0].time)
