"""Verify faint re-attacks within previously heard guitar shapes."""

import itertools

import numpy as np
from playing_position import placements
from scipy.fft import rfft


def complete_brushes(hands, obs, tuning, *, extra=()):
    """Check isolated strings inside a strummed phrase against both neighbors."""
    onset, frame = obs["onset"], obs["frame"]
    result = []
    for role, hand in enumerate(hands):
        rows = [
            (t, {p for _, p, _ in group})
            for t, group in itertools.groupby(sorted(hand), key=lambda x: x[0])
        ]
        other = [(a, p) for a, p, _ in hands[1 - role]]
        other.extend((a, p) for a, _, p, _ in extra)
        additions = []
        for i in range(1, len(rows) - 1):
            t, keys = rows[i]
            if len(keys) != 1:
                continue
            u, left = rows[i - 1]
            v, right = rows[i + 1]
            if min(len(left), len(right)) < 3 or max(t - u, v - t) > 0.5:
                continue
            if not any(
                0 <= j < len(rows)
                and len(rows[j][1]) >= 3
                and abs(rows[j][0] - t) <= 1
                for j in (i - 2, i + 2)
            ):
                continue
            common = left & right
            if not keys <= common or len(common) < 3:
                continue
            if any(abs(t - a) < 0.075 for a, _ in other):
                continue
            k = round(t * 100)
            if k < 8 or k + 9 >= len(onset):
                continue
            # The neighboring grips only nominate strings. Each needs a
            # new local onset peak and pitch support after the pick.
            supported = {}
            for p in sorted(common - keys):
                col = onset[:, p - 21]
                h = k - 4 + int(col[k - 4 : k + 5].argmax())
                peak = col[h]
                if peak < 0.4 or peak < col[h - 4 : h + 5].max():
                    continue
                if frame[h : h + 6, p - 21].mean() < 0.55:
                    continue
                if peak < max(col[h - 4], col[h + 4]) + 0.08:
                    continue
                supported[p] = (h, peak)
            grip = tuple(sorted(keys | supported.keys()))
            if len(supported) < 2 or len({p % 12 for p in grip}) < 3:
                continue
            if not placements(grip, tuning, 0):
                continue
            if not any(
                rising_partials(obs["waveform"], h, p, keys)
                or obs["offset"][h - 4 : h + 5, p - 21].max() >= 0.5
                for p, (h, _) in supported.items()
            ):
                continue
            additions.extend(
                (t, p, 0.3 + 0.55 * float(peak)) for p, (_, peak) in supported.items()
            )
        result.append(sorted(hand + additions))
    return result


def rising_partials(wave, frame, pitch, simultaneous):
    """Compare equal 80 ms windows, excluding harmonics of both hands."""
    t = frame * 160
    if t < 1280 or t + 1280 > len(wave):
        return False
    freq = 440 * 2 ** ((pitch - 69) / 12)
    bins = np.rint(freq * np.arange(1, 11) * 4096 / 16000).astype(int)
    other = 440 * 2 ** ((np.asarray(list(simultaneous)) - 69) / 12)
    shared = (other[:, None] * np.arange(1, 21) * 4096 / 16000).ravel()
    keep = np.all(abs(bins[:, None] - shared) > 6, axis=1) & (bins < 2045)
    if not keep.any():
        return False
    segment = wave[t - 1280 : t + 1280].reshape(2, 1280)
    z = abs(rfft(segment * np.hanning(1280).astype("f"), 4096))
    before, after = z[:, bins[keep, None] + np.arange(-2, 3)].max(2)
    return np.count_nonzero(after > 1.5 * before) * 2 > len(after)


def restore_strings(hands, obs, pulse, tuning, *, extra=()):
    """A nearby chord can propose a pitch. Only the string's attack can add it."""
    onset = obs["onset"]
    occupied = {}
    for hand in hands:
        for t, p, _ in hand:
            occupied.setdefault(round(t * 100), set()).add(p)
    for t, _, p, _ in extra:
        occupied.setdefault(round(t * 100), set()).add(p)
    output = []
    for hand in hands:
        rows = [
            (t, {p for _, p, _ in group})
            for t, group in itertools.groupby(hand, key=lambda x: x[0])
        ]
        result = list(hand)
        for i, (t, keys) in enumerate(rows):
            if len(keys) >= 6:
                continue
            nearby = [
                c
                for u, c in rows[max(0, i - 10) : i + 11]
                if u != t
                and abs(u - t) <= 2 * pulse
                and len(c) >= 2
                and len(c & keys) >= min(2, len(keys))
            ]
            if not nearby:
                continue
            k = round(t * 100)
            recent = set().union(*(occupied.get(h, ()) for h in range(k - 8, k + 9)))
            candidates = set().union(*nearby) - recent
            if not candidates:
                continue
            simultaneous = set().union(
                *(occupied.get(h, ()) for h in range(k - 7, k + 8))
            )
            grip = set(keys)
            for p in sorted(candidates):
                col = onset[:, p - 21]
                first = max(0, k - 4)
                h = first + int(col[first : k + 5].argmax())
                strength = col[h]
                if strength < 0.3 or strength < col[max(0, h - 6) : h + 7].max():
                    continue
                if not placements(tuple(sorted(grip | {p})), tuning, 0):
                    continue
                if not rising_partials(obs["waveform"], h, p, simultaneous):
                    continue
                grip.add(p)
                occupied[k].add(p)
                result.append((t, p, 0.3 + 0.55 * float(strength)))
        output.append(sorted(result))
    return output
