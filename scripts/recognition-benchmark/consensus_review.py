"""Review a decoded guitar using independent, time-aligned onset evidence."""
from collections import defaultdict

import numpy as np

from notation import written_bars
from score import validate
from stem_gtp import pair_events


def review_track(track, gaps, predictions, strokes, duration):
    notes = track['notes']
    if not notes or not predictions:
        return notes
    pairs = pair_events(notes, predictions)
    used = set(pairs.values())
    times = np.array([n['start'] for n in notes])
    grouped = defaultdict(list)
    for i, n in enumerate(notes):
        grouped[n['tick']].append(i)

    def probability(t, m):
        j = round(t*100)
        return float(gaps[max(0, j-5):j+6, m-21].max(initial=0))

    supported = np.array([probability(t, n['midi']) >= .5 for t, n in zip(times, notes)])
    confirmed = np.array([i in pairs for i in range(len(notes))])
    output = []
    setup = track['setup']
    for tick, indices in grouped.items():
        t = float(np.median(times[indices]))
        left, right = times.searchsorted([t-2, t+2])
        local = slice(left, right)
        # A model can go silent on a distorted or quiet part. Do not
        # treat its silence as evidence against the individual strings.
        if (right-left < 6 or confirmed[local].mean() < .75
                or supported[local].mean() < .6):
            output.extend(notes[i] for i in indices)
            continue
        group = []
        for i in indices:
            n = notes[i]
            if not (confirmed[i] or supported[i] or n.get('phaseReset')):
                if n['rise'] < .25 or n['gain'] < 2 or n['onset'] < .7:
                    continue
            group.append(n)
        output.extend(group)
        if not group:
            continue
        j = round(t*100)
        if strokes[max(0,j-5):j+6,:2].max(initial=0) < .3:
            continue
        # Look for strings omitted in partial strums. A recurring position
        # is only a proposal. Require two onset detections for this stroke.
        peers = [n for n in notes[local] if n['tick'] != tick]
        positions = defaultdict(list)
        for n in peers:
            positions[n['midi']].append((n['string'], n['fret']))
        options = []
        for k, (start, m, end) in enumerate(predictions):
            if k in used or abs(start-t) > .05 or end-start < .05 or m not in positions:
                continue
            if any(n['midi'] == m and abs(n['start']-start) < .1 for n in notes[local]):
                continue
            prob = probability(start, m)
            if prob >= .5:
                options.append((prob, k))
        for prob, k in sorted(options, reverse=True):
            start, m, end = predictions[k]
            if any(n['midi'] == m for n in group):
                continue
            slots = positions[m]
            for string, fret in sorted(set(slots), key=lambda s:-slots.count(s)):
                if slots.count((string, fret)) < 2 or any(n['string'] == string for n in group):
                    continue
                if any(n['string'] == string and
                       (n['start'] < start < n['end'] or n['tick'] < tick < n['tick']+n['ticks'])
                       for n in notes):
                    continue
                ticks = min(n['ticks'] for n in group)
                stop = min(end, duration)
                for n in notes:
                    if n['string'] == string and n['tick'] > tick:
                        stop = min(stop, n['start'])
                        ticks = min(ticks, n['tick']-tick)
                        break
                if stop-start < .05 or ticks <= 0:
                    continue
                addition = dict(start=start, midi=m, end=stop, ridgeEnd=stop,
                                strength=prob, string=string, fret=fret, techniques=[],
                                tick=tick, ticks=ticks, physicalSeconds=stop-start,
                                kind='strum', recovered=True)
                trial = sorted([*notes, *[n for n in output if n.get('consensus')], addition],
                               key=lambda n:n['start'])
                try:
                    validate(dict(clock=None, duration=duration,
                                  tracks=[dict(setup=setup, notes=trial)]))
                except ValueError:
                    continue
                addition['consensus'] = True
                used.add(k)
                group.append(addition)
                output.append(addition)
                break
    return sorted(output, key=lambda n:n['start'])


def revise_consensus(score, gaps, predictions, strokes):
    validate(score)
    if not score['clock']:
        return score
    for track, g, events, s in zip(score['tracks'], gaps, predictions, strokes, strict=True):
        track['notes'] = review_track(track, g, events, s, score['duration'])
        track['bars'] = written_bars(track['notes'], score['clock']['bars'])
    validate(score)
    return score
