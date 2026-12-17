"""Independent onset review before choosing guitar string positions."""

import numpy as np
from scipy.signal import find_peaks

from fretboard import group, RATE


def local_flux(audio, t):
    """Positive log-spectral change against frequency-local maxima."""
    pos = round(t * RATE)
    if pos < 1920 or pos + 1920 > len(audio):
        return 0.0
    w = np.lib.stride_tricks.sliding_window_view(audio[pos - 1920 : pos + 1920], 512)[::80]
    magnitude = abs(np.fft.rfft(w * np.hanning(512), axis=1))
    db = np.log1p(10 * magnitude)
    prev = np.maximum.reduce((db[:-4, :-2], db[:-4, 1:-1], db[:-4, 2:]))
    diff = np.maximum(0, db[4:, 1:-1] - prev)
    bands = np.array([diff[:, a:b].mean(axis=1) for a, b in ((20, 70), (70, 210))])
    return float(np.max(bands[:, 9:25].max(axis=1) / (0.02 + np.median(bands, axis=1))))


def decay_ratio(audio, t):
    j = round(t * RATE)
    before = np.linalg.norm(audio[j - 1920 : j - 480])
    return np.linalg.norm(audio[j + 480 : j + 1920]) / (before + 1e-8)


def candidate(frames, t, midi, strength):
    k = int(frames[:, 0].searchsorted(t))
    if k < 6 or k + 7 >= len(frames):
        return None
    level = frames[k : k + 7, midi - 20]
    onset = float(frames[k - 4 : k + 5, midi + 68].max())
    if onset < 0.2 or np.count_nonzero(level >= 0.18) < 3:
        return None
    return dict(
        start=float(t),
        midi=int(midi),
        frame=k,
        level=float(level.max()),
        rise=float(level.max() - frames[k - 6 : k, midi - 20].min()),
        gain=1.0,
        onset=onset,
        recovered=True,
        pitchSupport=True,
        strength=float(strength),
    )


def screen(events, predictions, gaps, strokes):
    """Compare candidate confidence with other attacks in the same passage."""
    from stem_gtp import pair_events

    matches = pair_events(events, predictions)
    times = np.array([n['start'] for n in events])
    supported = np.array([i in matches for i in range(len(events))])

    def evidence(n):
        j = round(n['start'] * 100)
        return gaps[max(0, j - 5) : j + 6, n['midi'] - 21].max(initial=0)

    confidence = np.array([evidence(n) for n in events])
    screened = []
    for i, n in enumerate(events):
        t = n['start']
        lo, hi = times.searchsorted([t - 2, t + 2])
        reliable = (
            hi - lo >= 8
            and supported[lo:hi].mean() >= 0.8
            and (confidence[lo:hi] >= 0.5).mean() >= 0.8
        )
        if reliable and not n.get('phaseReset') and confidence[i] < 0.5:
            j = round(t * 100)
            stroke = strokes[max(0, j - 5) : j + 6, :2].max(initial=0)
            neighbours = (abs(times[lo:hi] - t) < 0.065) & (confidence[lo:hi] >= 0.5)
            strong = n['gain'] >= 2 and n['rise'] >= 0.25 and n['onset'] >= 0.7
            # Reject isolated, uncorroborated detections or a secondary
            # tail under a substantially stronger attack. Protect quiet
            # notes if the detectors disagree about the surrounding phrase.
            if not strong and not supported[i] and (stroke < 0.3 or neighbours.any()):
                continue
            if confidence[i] < 0.25 and neighbours.any() and n['rise'] < 0.15 and n['gain'] < 1.5:
                continue
        screened.append(n)
    return screened


def recover(audio, mix, frames, events, predictions, strokes, gaps):
    events = screen(sorted(events, key=lambda n: n['start']), predictions, gaps, strokes)
    batches = group(events, 0.065)
    if len(batches) < 4:
        return events
    times = np.array([np.median([n['start'] for n in g]) for g in batches])
    shapes = [{n['midi'] for n in g} for g in batches]
    intervals = np.diff(times)
    ordered = sorted(predictions)
    at = np.array([r[0] for r in ordered])
    recovered = []
    # Arpeggios: a quiet single pick may have no rise in the existing
    # ridge. Require both an independently timed attack and a pitch peak.
    confidence = strokes[:, :2].max(axis=1)
    for j in find_peaks(confidence, height=0.3, distance=10)[0]:
        t = j / 100
        i = times.searchsorted(t)
        if i == 0 or i == len(times) or min(t - times[i - 1], times[i] - t) < 0.1:
            continue
        local = shapes[max(0, i - 4) : i + 4]
        if sum(len(s) == 1 for s in local) < max(4, 0.75 * len(local)):
            continue
        a, b = max(0, j - 5), j + 6
        peaks = gaps[a:b, 13:68].max(axis=0)
        m = int(peaks.argmax()) + 34
        if peaks.max() < 0.7 or sum(m in s for s in local) < 2:
            continue
        when = (a + int(gaps[a:b, m - 21].argmax())) / 100
        if min(abs(times - when)) < 0.09 or local_flux(audio, when) < 1.25:
            continue
        n = candidate(frames, when, m, peaks.max())
        if n:
            recovered.append(n)

    # Strums: look for repeated simultaneous attacks on held pitches.
    # Do not fill a gap just because it admits a regular subdivision.
    proposals = []
    for i, span in enumerate(intervals):
        if not 0.3 < span < 1.25 or len(shapes[i]) < 2 or not shapes[i] & shapes[i + 1]:
            continue
        if sum(len(s) > 1 for s in shapes[max(0, i - 3) : i + 5]) < 4:
            continue
        lo, hi = at.searchsorted([times[i] + 0.12, times[i + 1] - 0.12])
        hits = []
        for start, m, end in ordered[lo:hi]:
            if m not in shapes[i] or end - start < 0.045:
                continue
            if not hits or start - hits[-1][0][0] > 0.055:
                hits.append([])
            hits[-1].append((start, m))
        for batch in hits:
            if len(set(m for _, m in batch)) < 2:
                continue
            t = float(np.median([r[0] for r in batch]))
            proposals.append((i, t, times[i + 1] - t, batch))
    choices = {}
    for i, t, right, batch in proposals:
        near = abs(times[:-1] - times[i]) < 12
        similar = near & (abs(intervals - intervals[i]) <= 0.065)
        peers = {j for j, _, delay, _ in proposals if similar[j] and abs(delay - right) <= 0.065}
        # Do not fabricate evenly spaced repeats from ringing or a
        # delayed copy. Require a recurring, unambiguous time within the gap.
        competing = {j for j, _, delay, _ in proposals if similar[j] and abs(delay - right) > 0.10}
        if len(peers) <= len(competing) or len(peers) < max(3, 2 * similar.sum() / 3):
            continue
        if any(
            np.count_nonzero(near & (abs(intervals - gap) < 0.065)) <= similar.sum()
            for gap in (right, t - times[i])
        ):
            continue
        flux = local_flux(audio, t)
        if flux < 1 or max(flux, local_flux(mix, t)) < 1.5:
            continue
        if abs(right - (t - times[i])) < 0.10 and decay_ratio(audio, t) > 0.7:
            continue
        notes = {}
        for start, m in batch:
            n = candidate(frames, start, m, 0.65)
            if n:
                notes[m] = n
        if len(notes) >= 2 and (i not in choices or flux > choices[i][0]):
            choices[i] = (flux, list(notes.values()))
    for _, notes in choices.values():
        recovered.extend(notes)
    return sorted([*events, *recovered], key=lambda n: n['start'])
