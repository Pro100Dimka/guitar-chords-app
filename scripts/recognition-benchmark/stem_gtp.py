"""Adapt GTP note events to a separated guitar track before fingering.

All decisions are made from the audio-derived features for one guitar.
The reference score has no role in decoding.
"""
from collections import defaultdict

import numpy as np
from scipy.optimize import linear_sum_assignment


def pair_events(events, predictions):
    """Associate each model onset with at most one existing candidate."""
    candidates, onsets = defaultdict(list), defaultdict(list)
    for i, note in enumerate(events):
        candidates[note['midi']].append(i)
    for i, (_, pitch, *_) in enumerate(predictions):
        onsets[pitch].append(i)
    pairs = {}
    for pitch, indices in candidates.items():
        if pitch not in onsets:
            continue
        ts = np.array([events[i]['start'] for i in indices])
        other = onsets[pitch]
        distance = abs(ts[:, None]-[predictions[j][0] for j in other])
        rows, cols = linear_sum_assignment(np.where(distance <= .05, distance, 1e5))
        for row, col in zip(rows, cols):
            if distance[row, col] <= .05:
                pairs[indices[row]] = other[col]
    return pairs


def adapt_stem(events, frames, strokes, gaps, predictions):
    if not events or not predictions:
        return events
    pairs = pair_events(events, predictions)
    used = set(pairs.values())
    groups = []
    for i in sorted(range(len(events)), key=lambda j: events[j]['start']):
        if not groups or events[i]['start']-events[groups[-1][0]]['start'] > .065:
            groups.append([])
        groups[-1].append(i)
    times = np.array([np.median([events[i]['start'] for i in g]) for g in groups])
    shapes = [{events[i]['midi'] for i in group} for group in groups]
    chords = np.array([len(s) >= 2 for s in shapes])
    aligned = np.array([any(i in pairs for i in g) for g in groups])
    coverage = np.array([sum(i in pairs for i in g)/len(g) for g in groups])
    by_group = defaultdict(list)
    for k, (at, m, end) in enumerate(predictions):
        if k not in used:
            j = int(np.argmin(abs(times-at)))
            if abs(times[j]-at) <= .06:
                by_group[j].append(k)
    output = []
    for j, group in enumerate(groups):
        near = abs(times-times[j]) < 1.5
        # Calibration is local: on weak or contaminated stems leave the
        # original candidates alone when GTP cannot track the passage.
        agreement = coverage[near].mean()
        trusted = near.sum() >= 4 and agreement >= .65
        dense = chords[near].sum() >= max(3, near.sum()/2)
        # Avoid changing the grouping of a fast roll. A candidate shared
        # by two plausible sweeps can split one stroke into two attacks.
        early, late = events[group[0]]['start'], events[group[-1]]['start']
        isolated = ((not j or early-events[groups[j-1][-1]]['start'] >= .1)
                    and (j+1 == len(groups) or events[groups[j+1][0]]['start']-late >= .1))
        if not isolated:
            output.extend(dict(events[i], pitchSupport=True) if i in pairs else events[i]
                          for i in group)
            continue
        for i in group:
            n = events[i]
            t, m = n['start'], n['midi']
            center = round(t*100)
            window = slice(max(0, center-5), center+6)
            pitch = float(gaps[window, m-21].max(initial=0))
            stroke = float(strokes[window, :2].max(initial=0))
            if i in pairs:
                # Keep height evidence separate from harmonic identity.
                # A true octave can be quieter than the lower string.
                n = dict(n, pitchSupport=True)
                if trusted and dense and stroke >= .3 and pitch >= .4:
                    n['strength'] = max(n['strength'], .5+.35*pitch)
            elif trusted and len(group) > 1 and aligned[j] and not n.get('phaseReset'):
                # Preserve a strong isolated attack even if the model missed it.
                # Multi-string sweeps need a separate check for a ringing edge.
                # At high local agreement an unmatched note is weaker evidence
                # than a simultaneous string confirmed by both estimators.
                # Leave the physical solver a choice for playable, strong notes.
                if not (n['gain'] >= 2 and n['rise'] >= .25 and n['onset'] >= .7):
                    n = dict(n, strength=n['strength']*(1-.5*agreement))
            output.append(n)
        if not (trusted and dense and aligned[j]):
            continue
        # Each new string needs an observed stroke and independent pitch
        # evidence. Never complete the grip merely because it is playable.
        t = times[j]
        center = round(t*100)
        if strokes[max(0,center-5):center+6, :2].max(initial=0) < .3:
            continue
        for k in by_group.get(j, ()):
            at, m, end = predictions[k]
            if not 34 <= m <= 88 or end-at < .05 or m in shapes[j]:
                continue
            if any(m in shapes[h] for h in np.flatnonzero(abs(times-at) < .1)):
                continue
            slot = round(at*100)
            pitch = float(gaps[max(0,slot-5):slot+6, m-21].max(initial=0))
            peers = [shapes[h] for h in np.flatnonzero(near) if shapes[h] & shapes[j]]
            repeated = sum(m in s for s in peers) >= 2
            if pitch < (.4 if repeated else .55):
                continue
            left, right = frames[:,0].searchsorted([at-.04, at+.04])
            if left < 1 or right <= left:
                continue
            idx = int(left+frames[left:right,m+68].argmax())
            start = float(frames[idx,0])
            ridge = frames[idx:idx+7,m-20]
            level = float(ridge.max())
            attack = float(frames[idx,m+68])
            if (max(start, late)-min(start, early) > .065 or attack < .4
                    or np.count_nonzero(ridge >= .15) < 3
                    or any(x['midi'] == m and abs(x['start']-start) < .1 for x in output)):
                continue
            rise = level-float(frames[max(0,idx-6):idx,m-20].min())
            output.append(dict(midi=m, start=start, frame=idx, level=level, gain=1.,
                               onset=attack, rise=rise, strength=.4+.3*pitch+.2*attack,
                               pitchSupport=True, recovered=True, strokeRepeat=repeated))
    return sorted(output, key=lambda n:n['start'])
