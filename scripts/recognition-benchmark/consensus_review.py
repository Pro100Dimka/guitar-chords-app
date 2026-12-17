"""Review a decoded guitar using independent, time-aligned onset evidence."""
from collections import defaultdict

import numpy as np

from notation import written_bars
from score import validate
from stem_gtp import pair_events


def review_track(track, gaps, predictions, strokes, duration, candidates):
    notes = track['notes']
    if not notes or not predictions:
        return notes
    if gaps.ndim != 2 or gaps.shape[1] != 88 or strokes.shape != (len(gaps), 3):
        raise ValueError('Expected corresponding 100 Hz activations')
    pairs = pair_events(notes, predictions)
    used = set(pairs.values())
    detected = set(pair_events([dict(start=r[0], midi=r[1]) for r in candidates],
                               predictions).values())
    times = np.array([n['start'] for n in notes])
    grouped = defaultdict(list)
    for i, n in enumerate(notes):
        grouped[n['tick']].append(i)

    def probability(t, m):
        j = round(t*100)
        return float(gaps[max(0, j-5):j+6, m-21].max(initial=0))

    supported = np.array([probability(t, n['midi']) >= .5 for t, n in zip(times, notes)])
    confirmed = np.array([i in pairs for i in range(len(notes))])
    ordered = sorted(range(len(predictions)), key=lambda k: predictions[k][0])
    starts = np.array([predictions[k][0] for k in ordered])
    output = []
    additions = []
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
            if (not (confirmed[i] or supported[i] or n.get('phaseReset'))
                    and all(k in n for k in ('rise', 'gain', 'onset'))):
                if n['rise'] < .25 or n['gain'] < 2 or n['onset'] < .7:
                    continue
            group.append(n)
        # Keep isolated picks and never delete the entire rhythmic event.
        if not group:
            group = [notes[i] for i in indices]
        output.extend(group)
        if len(group) < 2:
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
        lo, hi = starts.searchsorted([t-.05, t+.05])
        for k in ordered[lo:hi]:
            start, m, end = predictions[k]
            if k in used or abs(start-t) > .05 or end-start < .05 or m not in positions:
                continue
            if any(n['midi'] == m and abs(n['start']-start) < .1 for n in notes[local]):
                continue
            prob = probability(start, m)
            repeated = any(n['midi'] == m and abs(n['start']-start) < .65 for n in peers)
            if prob >= .5 and (k in detected or repeated):
                options.append((prob, k))
        for prob, k in sorted(options, reverse=True):
            start, m, end = predictions[k]
            if any(n['midi'] == m for n in group):
                continue
            slots = positions[m]
            for string, fret in sorted(set(slots), key=lambda s:-slots.count(s)):
                if slots.count((string, fret)) < 2 or any(n['string'] == string for n in group):
                    continue
                occupied = [n for n in notes if n['string'] == string]
                occupied.extend(n for n in additions if n['string'] == string)
                if any(n['tick'] == tick or (n['tick'] < tick and
                       (n['end'] > start or n['tick']+n['ticks'] > tick)) for n in occupied):
                    continue
                ticks = min(n['ticks'] for n in group)
                stop = min(end, duration)
                for n in sorted(occupied, key=lambda n:n['tick']):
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
                trial = sorted([*notes, *additions, addition],
                               key=lambda n:n['start'])
                try:
                    validate(dict(clock=None, duration=duration,
                                  tracks=[dict(setup=setup, notes=trial)]))
                except ValueError:
                    continue
                addition['consensus'] = True
                additions.append(addition)
                used.add(k)
                group.append(addition)
                output.append(addition)
                break
    return sorted(output, key=lambda n:n['start'])


def revise_consensus(score, gaps, predictions, strokes, candidates, *,
                     guitars=None, heads=None, chords=None):
    validate(score)
    if not score['clock']:
        return score
    for i, (track, g, events, s, pre) in enumerate(zip(
            score['tracks'], gaps, predictions, strokes, candidates, strict=True)):
        track['notes'] = review_track(track, g, events, s, score['duration'], pre)
        if guitars is not None and heads is not None:
            from string_sweep import restore_strings
            restore_strings(track, guitars[i], heads[i], g, s, score['duration'])
            if chords is not None:
                from joint_strums import revise_grips
                from phrase_hand import revoice_picks
                from string_contact import contacts
                from strum_phrases import review_repeats
                revise_grips(track, heads[i], g, s, chords[i], score['duration'])
                contacts(track, heads[i], g, s, chords[i], score['duration'],
                         score['clock']['pulseTicks'], events)
                review_repeats(track, score['clock'], score['duration'], guitars[i],
                               heads[i], events, s, g)
                revoice_picks(track)
        track['bars'] = written_bars(track['notes'], score['clock']['bars'])
    validate(score)
    return score
