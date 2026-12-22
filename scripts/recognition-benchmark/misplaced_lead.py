"""Experimental, conservative cross-stem check for displaced high guitar leads."""

import itertools
from pathlib import Path

import numpy as np
from scipy.fft import rfft
from scipy.ndimage import (
    label,
    maximum_filter1d,
    median_filter,
    minimum_filter1d,
    uniform_filter1d,
)
from scipy.signal import resample_poly

KEYS = np.arange(47, 88.25, 0.25)
BINS = np.rint(
    440 * 2 ** ((KEYS - 69) / 12)[:, None] * np.arange(1, 7) * 4096 / 16000
).astype(int)
WIN = np.hanning(1600).astype("f")


def spectrum(x):
    return maximum_filter1d(abs(rfft(x * WIN, n=4096)), 5, axis=1)


def windows(x):
    return np.lib.stride_tricks.sliding_window_view(x, 1600)[::640]


def path(scores):
    # Quarter-tone steps with a capped jump cost for changes of string.
    ids = np.arange(len(KEYS))
    offsets = np.array([0, 1, -1, 2, -2, 4, -4, 8, -8])
    near = ids[:, None] + offsets
    penalty = np.where((near < 0) | (near >= len(ids)), np.inf, 0.15 * abs(offsets))
    near = near.clip(0, len(ids) - 1)
    trace = np.empty(scores.shape, dtype=np.int32)
    cost = np.zeros(len(ids))
    for i, row in enumerate(scores):
        candidates = cost[near] - penalty
        j = candidates.argmax(1)
        jump = cost.argmax()
        local = candidates[ids, j]
        trace[i] = np.where(local < cost[jump] - 1.65, jump, near[ids, j])
        cost = row + np.maximum(local, cost[jump] - 1.65)
    result = np.empty(len(scores), int)
    k = cost.argmax()
    for i in reversed(range(len(scores))):
        result[i] = k
        k = trace[i, k]
    return result


def contour(v):
    data = windows(v)
    scores = []
    peaks = []
    for i in range(0, len(data), 128):
        y = spectrum(data[i : i + 128])
        peak = y.max(1)
        peaks.append(peak)
        h = y[:, BINS] / (peak[:, None, None] + 1e-10)
        sal = np.sqrt(h) * np.array([1.4, 1, 0.85, 0.7, 0.6, 0.5], dtype="f")
        scores.append(sal.sum(2) + 0.7 * h[:, :, 0] + 0.28 * np.sqrt(h[:, :, 2]))
    scores = np.vstack(scores)
    idx = path(scores)
    peak = np.concatenate(peaks)
    valid = (peak > np.percentile(peak, 75) * 0.12) & (
        scores[np.arange(len(idx)), idx] > 2.9
    )
    return idx, valid


def unusual(idx, valid, h):
    # Compare timbre with non-adjacent voiced examples from the same recording.
    h = h / (np.linalg.norm(h, axis=1)[:, None] + 1e-8)
    i = np.arange(len(h))
    f = np.minimum(len(h) - 1, np.arange(len(idx)) // 12)
    w = np.bincount(f, weights=valid, minlength=len(h)) >= 6
    novelty = np.zeros(len(h))
    for j in range(0, len(h), 256):
        sim = np.einsum("ij,kj->ik", h[j : j + 256], h)
        outside = (abs(i[j : j + 256, None] - i) > 10) & w[None, :]
        novelty[j : j + 256] = 1 - np.partition(np.where(outside, sim, 0), -5, axis=1)[
            :, -5:
        ].mean(1)

    def smooth(x):
        return uniform_filter1d(x.astype(float), 125)

    good = smooth(valid)
    use = good > 0.5
    if use.sum() < 25 * 20:
        return np.zeros(len(idx), bool)

    def outlier(y):
        avg = smooth(y * valid) / (good + 1e-8)
        med = np.median(avg[use])
        return avg > med + 2 * 1.4826 * np.median(abs(avg[use] - med))

    pitch = KEYS[idx]
    stable = (maximum_filter1d(pitch, 7) - minimum_filter1d(pitch, 7) <= 0.25) & valid
    mask = use & outlier(pitch) & outlier(novelty[f]) & (smooth(stable) > 0.12)
    labels, _ = label(mask)
    return mask & (np.bincount(labels)[labels] >= 75)


def proposals(v, idx, valid, mask):
    pitch = np.rint(median_filter(KEYS[idx], 3)).astype(int)
    bounds = np.r_[0, np.where(np.diff(pitch) != 0)[0] + 1, len(idx)]
    result = []
    for i, j in itertools.pairwise(bounds):
        if j - i < 4 or not mask[i] or valid[i:j].mean() < 0.6:
            continue
        if pitch[i] < np.median(pitch[max(0, i - 75) : j + 75]) - 7:
            continue
        # Check the partials of the tracked pitch, including the pre-attack floor.
        a = max(0, i - 3)
        b = min(j, i + 5)
        if i - a < 2:
            continue
        y = spectrum(windows(v)[i:b])
        bins = BINS[idx[i:b]]
        h = np.take_along_axis(y, bins, axis=1) / (y.max(1, keepdims=True) + 1e-10)
        result.append((i, j, int(pitch[i]), bins, h))
    return result


def confirm(g, candidates):
    hits = []
    for i, j, p, bins, h in candidates:
        # A picked note may settle on the fret after a short glide.
        # Look for the rise in the guitar, not just the first stable frame.
        best = None
        for shift in (0, -1, 1, -2, 2):
            k = i + shift
            if k < 2 or k >= j - 1:
                continue
            a = max(0, k - 3)
            x = spectrum(windows(g)[a : k + 2])
            if len(x) < k - a + 2:
                continue
            power = x[-2:]
            b = max(0, shift)
            partial = np.take_along_axis(power, bins[b : b + 2], axis=1)
            floor = np.median(x[:-2], axis=0)[bins[b : b + 2]]
            shared = (partial > 0.12 * power.max(1, keepdims=True)) & (
                h[b : b + 2] > 0.12
            )
            rising = shared & (partial > 1.5 * floor)
            noise = np.median(power, axis=1, keepdims=True)
            weak = (
                (partial > 3 * noise) & (partial > 1.4 * floor) & (h[b : b + 2] > 0.1)
            )
            if (shared.sum(1).max() >= 2 and rising.any()) or weak.sum(1).max() >= 2:
                best = k
                break
        if best is None:
            continue
        t = float(0.05 + 0.04 * best)
        if hits and hits[-1][1] > t:
            start, _, q, v = hits[-1]
            hits[-1] = (start, t, q, v)
        hits.append((t, float(0.05 + 0.04 * j), p, 0.75))
    # Extend an uninterrupted tone through brief pitch fluctuations.
    candidate_starts = np.array([0.05 + 0.04 * c[0] for c in candidates])
    for n, (t, end, p, v) in enumerate(hits):
        left, right = candidate_starts.searchsorted([end, end + 0.12], side="right")
        for i, j, q, *_ in candidates[left:right]:
            if (
                q == p
                and 0 < 0.05 + 0.04 * i - end <= 0.12
                and (n + 1 == len(hits) or 0.05 + 0.04 * j < hits[n + 1][0])
            ):
                hits[n] = (t, 0.05 + 0.04 * j, p, v)
    # Keep the edges of a supported phrase even after a long held note.
    phrases = []
    for note in hits:
        if not phrases or note[0] - phrases[-1][-1][1] >= 2:
            phrases.append([])
        phrases[-1].append(note)
    return [
        note
        for group in phrases
        if len(group) >= 3 and len({n[2] for n in group}) > 1
        for note in group
    ]


def follow_tail(notes, idx, valid):
    """Follow connected pitch motion after a confirmed fretted note.

    Only extend on voiced frames. A break, a leap or a new attack ends
    the trajectory. Never turn the intermediate pitches into new attacks.
    """
    pitch = KEYS[idx]
    result = []
    for n, (t, end, p, velocity) in enumerate(notes):
        limit = notes[n + 1][0] if n + 1 < len(notes) else np.inf
        j = round((end - 0.05) / 0.04)
        while (
            0 < j < len(idx)
            and valid[j - 1]
            and valid[j]
            and abs(pitch[j] - pitch[j - 1]) <= 1
            and abs(pitch[j] - p) <= 2
            and end < limit
        ):
            j += 1
            end = min(limit, float(0.05 + 0.04 * j))
        result.append((t, end, p, velocity))
    return result


def scan(voice, *, with_source=False):
    model = Path.home() / ".cache/freetune-stems/yamnet.onnx"
    if not model.is_file():
        raise FileNotFoundError(f"Для --check-lead нужна модель YAMNet: {model}")
    if len(voice) < 44100 * 20:
        return ([], None) if with_source else []
    import onnxruntime as ort

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    net = ort.InferenceSession(str(model), opts, providers=["CPUExecutionProvider"])
    v = resample_poly(voice, 160, 441)
    idx, valid = contour(v)
    classes, h = net.run(
        [o.name for o in net.get_outputs()[:2]], {net.get_inputs()[0].name: v}
    )
    candidates = proposals(v, idx, valid, unusual(idx, valid, h))
    # YAMNet speech, singing, choir, yodelling, chant, rap, humming and
    # vocal music. Keep this evidence separate from pitch tracking.
    vocal = classes[:, [0, *range(24, 33), 249, 250]].max(axis=1)
    return (candidates, (v, idx, valid, vocal)) if with_source else candidates


def reserve(parts, lead, tuning):
    """Keep the tracked line on one hand. Move playable accompaniment as a unit."""
    from playing_position import placements

    if not lead:
        return parts
    low, high = parts
    starts = np.array([n[0] for n in lead])
    spans = []
    for t, end, *_ in lead:
        if spans and t - spans[-1][1] < 2:
            spans[-1][1] = end
        else:
            spans.append([t, end])

    def inside(t):
        return any(a - 0.07 <= t <= b + 0.07 for a, b in spans)

    def duplicate(t, p):
        i = starts.searchsorted(t)
        return any(
            abs(t - s) < 0.075 and p == q for s, _, q, _ in lead[max(i - 1, 0) : i + 1]
        )

    rhythm = [n for n in low if not duplicate(n[0], n[2])]
    solo = list(lead)
    shapes = {}
    for t, _, p, _ in rhythm:
        if inside(t):
            shapes.setdefault(t, set()).add(p)
    for t, group in itertools.groupby(sorted(high), key=lambda n: n[0]):
        notes = [n for n in group if not duplicate(t, n[2])]
        pitches = shapes.get(t, set()) | {n[2] for n in notes}
        if (
            inside(t)
            and pitches
            and min(pitches) >= tuning[0]
            and placements(tuple(sorted(pitches)), tuning, 0)
        ):
            rhythm.extend(notes)
        else:
            solo.extend(notes)
    return sorted(rhythm), sorted(solo)
