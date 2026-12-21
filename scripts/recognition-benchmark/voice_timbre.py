"""Estimate two timbre profiles from the current performance only."""

import numpy as np
from scipy.fft import rfft
from scipy.ndimage import median_filter


def fingerprint(rows, route, wave, frame):
    """Regularized Fisher projection of string attacks and their envelopes.

    Contrast the first ten partials over the 120 ms attack with the preceding
    window and the following decay. Use chord tones as rhythm anchors; avoid
    using unassigned single notes as negative examples.
    """
    tones = [(i, p) for i, (_, keys, _) in enumerate(rows) for p in keys]
    labels = np.array(
        [
            1 if p in route[i][1] else (0 if len(route[i][0]) > 1 else -1)
            for i, p in tones
        ]
    )
    if min(np.count_nonzero(labels == role) for role in (0, 1)) < 10:
        return None

    times = np.array([round(rows[i][0] * 100) for i, p in tones])
    pitches = np.array([p for i, p in tones])
    freq = 440 * 2 ** ((pitches - 69) / 12)
    bins = np.rint(freq[:, None] * np.arange(1, 11) * 4096 / 16000).astype(int)
    window = np.hanning(1920).astype("f")
    wave = np.pad(wave, (1920, 3840))

    def magnitudes(delay):
        # Bound FFT memory even on full songs. Multiple strings can share a window.
        mags = []
        for start in range(0, len(tones), 128):
            block = slice(start, start + 128)
            positions, inverse = np.unique(times[block], return_inverse=True)
            clips = wave[(positions[:, None] + delay) * 160 + 1920 + np.arange(1920)]
            spectrum = abs(rfft(clips * window, 4096))
            idx = bins[block, :, None] + np.arange(-2, 3)
            m = spectrum[inverse[:, None, None], idx.clip(0, 2048)].max(2)
            m[bins[block] > 2048] = 0
            mags.append(m)
        return np.concatenate(mags)

    attack = magnitudes(0)
    energy = np.linalg.norm(attack, axis=1)
    ref = median_filter(energy, 51) + 1e-6
    shape = np.sqrt(attack / (energy[:, None] + 1e-6))

    def level(delay):
        return np.log(0.1 + np.linalg.norm(magnitudes(delay), axis=1) / ref)

    envelope = frame[
        np.minimum(len(frame) - 1, times[:, None] + np.arange(0, 41, 5)),
        pitches[:, None] - 21,
    ]
    features = np.column_stack(
        [
            shape,
            np.log(0.1 + energy / ref),
            level(-12),
            level(12),
            envelope[:, 0],
            envelope[:, 1:4].mean(1),
            envelope[:, 4:].mean(1),
            [rows[i][2][p][0] for i, p in tones],
        ]
    )
    features = (features - features.mean(0)) / (features.std(0) + 1e-5)
    solo = features[labels == 1]
    rhythm = features[labels == 0]
    delta = solo.mean(0) - rhythm.mean(0)
    covariance = np.cov(solo.T) + np.cov(rhythm.T) + np.eye(features.shape[1])
    coef = np.linalg.solve(covariance, delta)
    score = (features - (solo.mean(0) + rhythm.mean(0)) / 2) @ coef
    return dict(zip(tones, score, strict=True))


def by_timbre(rows, route, pulse, wave, frame, tuning, *, extra=()):
    """Use local melodic continuity and measured timbre together, once per attack."""
    from playing_position import placements
    from spatial_lead import preserve_register

    if len({tuple(b) for a, b in route if a and b}) < 3:
        return route
    score = fingerprint(rows, route, wave, frame)
    if score is None:
        return route
    protected = np.zeros(len(rows), dtype=bool)
    if extra:
        times = np.array([r[0] for r in rows])
        for start, end, *_ in extra:
            protected[
                times.searchsorted(start - pulse) : times.searchsorted(
                    end + pulse, side="right"
                )
            ] = True
    result = list(route)
    chords = [set(keys) for _, keys, _ in rows]
    for i, ((t, keys, _), (_, lead)) in enumerate(zip(rows, route, strict=True)):
        if protected[i]:
            continue
        near = [
            j
            for j in range(max(0, i - 24), min(len(rows), i + 25))
            if j != i and abs(rows[j][0] - t) <= pulse * 4 and route[j][1]
        ]
        if lead:
            # Keep connected phrases, even if a middle note sounds like the backing.
            if (
                len(lead) > 1
                or score[i, lead[0]] >= 0
                or not placements(tuple(keys), tuning, 0)
            ):
                continue
            # A solo attack between strums has no competing chord. Do not
            # dismantle a line of quiet, similarly coloured notes together.
            if len(keys) == 1 and any(
                abs(rows[j][0] - t) <= 2 * pulse and abs(route[j][1][-1] - lead[0]) <= 5
                for j in near
            ):
                continue
            adjacent = [j for j in near if abs(rows[j][0] - t) <= pulse]
            if any(
                abs(route[j][1][-1] - lead[0]) <= 5 and score[j, route[j][1][-1]] > 0
                for j in adjacent
            ):
                continue
            if adjacent and adjacent[0] < i < adjacent[-1]:
                continue
            result[i] = (keys, [])
            continue
        if len({tuple(route[j][1]) for j in near if route[j][0]}) < 2:
            continue
        p = max(keys, key=lambda p: score[i, p])
        if score[i, p] <= 0:
            continue
        # Do not pull apart a recurring voicing on the strength of one bright partial.
        if any(
            j != i
            and chords[i] <= chords[j]
            and not route[j][1]
            and abs(rows[j][0] - t) <= pulse * 3
            and len(chords[j]) >= 2
            for j in range(max(0, i - 16), min(len(rows), i + 17))
        ):
            continue
        if not any(
            abs(route[j][1][-1] - p) <= 5 and abs(rows[j][0] - t) <= pulse * 2
            for j in near
        ):
            continue
        others = [q for q in keys if q != p]
        if others and (
            not placements(tuple(others), tuning, 0)
            or max(score[i, q] for q in others) > 0
        ):
            continue
        result[i] = (others, [p])
    return preserve_register(rows, route, result, pulse)
