"""Offline phrase decoding from the original stereo mix and guitar bus."""

import itertools
from collections import Counter

import numpy as np
from fretboard import RATE, STANDARD

PITCHES = np.arange(40, 85)
HARM = np.arange(1, 9)


def salience(level):
    """Compressed harmonic sum, discounting stacks explained by higher pitches."""
    total = level.sum(-1)
    even = level[..., 1::2].sum(-1)
    thirds = level[..., 2::3].sum(-1)
    # Missing fundamentals still have odd and even partials. Penalise a
    # putative subharmonic with evidence only at multiples of two or three.
    independent = total - np.maximum(even, thirds)
    # The fundamental already contributes to both terms. Counting it again
    # favours the octave when a high partial is stronger than the root.
    return np.sqrt(total * np.maximum(0, independent))


def peaks(audio, starts):
    # 128 ms window. Search the same detuning for a whole family of peaks.
    size = 2048
    x = audio[(starts[:, None] + np.arange(size)).clip(0, len(audio) - 1)]
    z = np.fft.rfft(x * np.hanning(size).astype('f')[None, :, None], 8192, axis=1)
    mag = np.linalg.norm(z, axis=2)
    hz = 440 * 2 ** ((PITCHES[:, None] - 69) / 12) * HARM
    bins = np.rint(
        8192 / RATE * hz[None, :, :] * 2 ** (np.arange(-30, 31, 10)[:, None, None] / 1200)
    ).astype(int)
    valid = bins < 4085
    bins = bins.clip(10, 4085)
    # Remove the local noise floor without suppressing a weak fundamental.
    floor = (mag[:, bins - 9] + mag[:, bins + 9]) * 0.5
    return np.maximum(0, mag[:, bins] - floor) * valid


def harmonic_frames(mix, guitar, times):
    if mix.shape != guitar.shape or mix.ndim != 2 or mix.shape[1] != 2 or not len(mix):
        raise ValueError('Expected aligned nonempty stereo')
    result = []
    for start in range(0, len(times), 48):
        k = np.rint(np.asarray(times[start : start + 48]) * RATE).astype(int)

        def common(indices):
            return np.sqrt(peaks(mix, indices) * peaks(guitar, indices))

        prior = common(k - 2048)
        current = common(k)
        attack = np.maximum(current - prior, 0)
        power = np.sqrt(attack + 0.12 * current) / HARM**0.25
        quality = salience(power)
        shift = quality.argmax(1)
        selected = (np.arange(len(k))[:, None], shift, np.arange(len(PITCHES)))
        result.append(np.stack([power[selected], attack[selected], current[selected]], axis=1))
    return np.concatenate(result) if result else np.empty((0, 3, len(PITCHES), len(HARM)))


def phrases(events):
    # Break the sequence at rests longer than one quarter note.
    result = []
    for i in sorted(events):
        if not result or i - result[-1][-1] > 4:
            result.append([])
        result[-1].append(i)
    return [g for g in result if len(g) >= 4]


def align(group, groups, events):
    """Find similar statements allowing an incomplete pickup at either end."""
    peers = []
    for other in groups:
        if group == other or max(len(group), len(other)) > 2 * min(len(group), len(other)):
            continue
        candidates = []
        for offset in {other[0] - group[0], other[-1] - group[-1]}:
            common = [i for i in group if i + offset in other]
            equal = sum(events[i] == events[i + offset] for i in common)
            candidates.append((equal, len(common), offset))
        equal, length, offset = max(candidates)
        if length >= 0.6 * len(group) and equal >= max(2, length * 0.4):
            peers.append({j - offset: events[j] for j in other})
    return peers


def best_path(rows):
    # Every state carries pitch, string and fret. Price hand shifts once
    # per transition, allowing open strings to connect two positions.
    state = np.zeros(1)
    prev = None
    history = []
    for row in rows:
        points = np.array([v[:3] for v in row])
        if prev is None:
            penalty = np.zeros((1, len(row)))
        else:
            dm, ds, df = np.abs(prev[:, None] - points[None, :]).transpose(2, 0, 1)
            fretted = (prev[:, None, 2] > 0) & (points[None, :, 2] > 0)
            penalty = (
                0.12 * np.maximum(ds - 1, 0)
                + 0.1 * np.maximum(df - 2, 0) * fretted
                + 0.05 * np.maximum(dm - 7, 0)
            )
        values = state[:, None] - penalty
        state = values.max(0) + np.array([v[3] for v in row])
        history.append(values.argmax(0))
        prev = points
    k = state.argmax()
    result = []
    for row, back in zip(reversed(rows), reversed(history), strict=True):
        result.append(row[k])
        k = back[k]
    return result[::-1]


def contexts(events, slot):
    # Match short internal motifs even in uninterrupted playing. A missing
    # pitch cannot participate in the comparison that selects its examples.
    neighborhood = [d for d in range(-8, 9) if d and slot + d in events]
    if len(neighborhood) < 3:
        return Counter()
    votes = Counter()
    for h, m in events.items():
        if abs(slot - h) <= 8 or abs(slot - h) > 128:
            continue
        hits = sum(events.get(h + d) == events[slot + d] for d in neighborhood)
        if hits >= max(3, 0.65 * len(neighborhood)):
            votes[m] += 1
    return votes


def review(
    frames, events, rhythm, *, audition_unisons=False, repitch=False, tuning=STANDARD, capo=0
):
    """Propose a monophonic alternative. Never modify the backing track."""
    if not events or any(m not in PITCHES or i < 0 or i >= len(frames) for i, m in events.items()):
        return []
    power, attack, current = frames.transpose(1, 0, 2, 3)
    quality = salience(power)
    quality /= np.maximum(quality.max(1, keepdims=True), 1.0e-6)
    fixed = set(rhythm)
    groups = phrases(events)
    changes = []
    for group in groups:
        peers = align(group, groups, events)
        pulse = Counter(np.diff(group)).most_common(1)[0][0]
        times = set(group)
        for a, b in itertools.pairwise(group):
            if b - a == 2 * pulse:
                times.add(a + pulse)
        rows = []
        used = []
        for i in sorted(times):
            old = events.get(i)
            votes = Counter(v[i] for v in peers if i in v)
            if old is None and not votes:
                votes = contexts(events, i)
            real = (attack[i] > 0.12 * current[i].max()).sum(1)
            # Unrelated partials of a simultaneous chord must not dominate
            # an absent fundamental or introduce a lower octave.
            row = []
            for j, pitch in enumerate(PITCHES):
                m = int(pitch)
                agreement = votes[m] / max(1, len(peers), sum(votes.values()))
                if old != m:
                    if old is not None and not repitch:
                        continue
                    if real[j] < 2:
                        continue
                    if (i, m) in fixed and (not audition_unisons or old is not None):
                        continue
                    if quality[i, j] < 0.45:
                        continue
                    if old is None:
                        if votes[m] < 2 or agreement < 0.6:
                            continue
                    elif (
                        votes[m] < 2
                        or votes[m] <= votes[old]
                        or quality[i, j] <= quality[i, old - int(PITCHES[0])]
                    ):
                        continue
                value = quality[i, j] + 0.8 * agreement + 0.42 * (m == old)
                for string, root in enumerate(reversed(tuning), 1):
                    fret = m - root - capo
                    if 0 <= fret <= 24 - capo:
                        row.append((m, string, fret, value - 0.01 * fret))
            if row:
                rows.append(row)
                used.append(i)
            elif old is not None:
                break
        else:
            for i, (m, string, fret, _) in zip(used, best_path(rows), strict=True):
                if events.get(i) != m:
                    changes.append((int(i), events.get(i), m, string, fret))
    return changes
