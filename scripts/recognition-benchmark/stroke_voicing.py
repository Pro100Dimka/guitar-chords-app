"""Experimental phrase-level evidence for the Drive accompaniment."""

import itertools
from collections import Counter

import numpy as np


def pitch_votes(times, predictions):
    votes = [set() for _ in times]
    if not votes:
        return votes
    edges = (np.array(times[1:]) + times[:-1]) / 2
    for at, midi, *_ in predictions:
        i = int(np.searchsorted(edges, at))
        if abs(times[i] - at) <= 0.065:
            votes[i].add(int(midi))
    return votes


def review_pulse(strikes, owners, votes, flux, confidence):
    # Infer a dominant subdivision locally. A repeated pattern alone cannot trigger a stroke.
    selected = set(strikes)
    keep = selected.copy()
    borders = np.flatnonzero(np.r_[True, np.diff(owners) != 0, True])
    patterns = [
        {k - a for k in range(a, b) if k in selected} for a, b in itertools.pairwise(borders)
    ]
    for j, pattern in enumerate(patterns):
        if len(pattern) < 4:
            continue
        start = borders[j]
        size = borders[j + 1] - start
        # Match by the rest of the bar so that the disputed stroke
        # cannot decide which neighbours are trusted.
        for phase in range(size):
            i = int(start + phase)
            context = pattern - {phase}
            peers = []
            for l in range(max(0, j - 6), min(len(patterns), j + 7)):
                if j == l or borders[l + 1] - borders[l] != size:
                    continue
                other = patterns[l] - {phase}
                if len(context & other) >= 0.65 * len(context | other):
                    peers.append(phase in patterns[l])
            if len(peers) < 3:
                continue
            rate = sum(peers) / len(peers)
            if (
                rate >= 0.8
                and votes[i]
                and flux[i] > 0.2
                and (len(votes[i]) >= 2 or confidence[i] > 0.3)
            ):
                keep.add(i)
            if (
                rate <= 0.2
                and confidence[i] < 0.4
                and flux[i] < 0.85
                and len(keep.intersection(range(start, start + size))) > 4
            ):
                keep.discard(i)
    for i, owner in enumerate(owners):
        if i < 4 or i + 4 >= len(owners) or owners[i - 4] != owner or owners[i + 4] != owner:
            continue
        if not all(i + d in selected for d in (-4, -2, 2, 4)):
            continue
        if any(i + d in selected for d in (-3, -1, 1, 3)):
            continue
        if len(votes[i]) >= 2 and (flux[i] > 0.35 or confidence[i] > 0.45):
            keep.add(i)
    for i in strikes:
        if i < 3 or i + 3 >= len(owners) or owners[i - 3] != owners[i + 3]:
            continue
        if (
            all(i + d in selected for d in (-3, -1, 1, 3))
            and not ({i - 2, i + 2} & selected)
            and flux[i] < 0.5
            and confidence[i] < 0.3
            and len(votes[i]) < 3
        ):
            keep.discard(i)
    return sorted(keep)


def phrase_shapes(strikes, times, labels, shapes, transpose, votes, standard):
    """Use neighbouring attacks of the same grip to resolve partial observations."""
    result = {}
    for j, i in enumerate(strikes):
        root, minor, _ = labels[i]
        shape = shapes[(root - transpose) % 12, minor]
        ids = [s for s, f in enumerate(shape) if f >= 0]
        midi = {s: standard[s] + transpose + shape[s] for s in ids}
        peers = [i]
        for direction in (-1, 1):
            for step in range(1, 5):
                k = j + step * direction
                if not 0 <= k < len(strikes):
                    break
                other = strikes[k]
                if abs(times[other] - times[i]) > 1.25 or labels[other][:2] != (root, minor):
                    break
                peers.append(other)
        if len(peers) < 3:
            continue
        freq = Counter(m for k in peers for m in votes[k])
        # Require repeated polyphonic support and a locally audible attack.
        sounding = {s for s, m in midi.items() if m in votes[i]}
        if not sounding:
            continue
        core = {
            s for s, m in midi.items() if (m - root) % 12 in (0, 7) and freq[m] * 2 >= len(peers)
        }
        if len(core) < 2:
            continue
        # A saturated fifth also generates strong upper partials. Follow the
        # low voicing when its three strings repeatedly attack together.
        low = ids[:3]
        if (
            [midi[s] - midi[low[0]] for s in low] == [0, 7, 12]
            and len(core.intersection(low)) >= 2
            and sounding.intersection(low)
        ):
            bottom = {midi[s] for s in low}
            if sum(len(votes[k] & bottom) >= 2 for k in peers) * 2 >= len(peers):
                selected = {s for s in low if freq[midi[s]]}
                if len(selected) < 2:
                    continue
                for s in ids[3:]:
                    if s not in sounding or freq[midi[s]] * 3 < 2 * len(peers):
                        break
                    selected.add(s)
                result[i] = tuple(f if s in selected else -1 for s, f in enumerate(shape))
                continue
        if len(sounding) < 2:
            continue
        selected = {s for s in sounding if freq[midi[s]] * 2 >= len(peers)}
        for s in core:
            if (
                min(sounding) < s < max(sounding)
                or freq[midi[s]] * 4 >= 3 * len(peers)
                and abs(s - min(sounding)) <= 1
            ):
                selected.add(s)
        if len(selected) >= 2:
            result[i] = tuple(f if s in selected else -1 for s, f in enumerate(shape))
    return result
