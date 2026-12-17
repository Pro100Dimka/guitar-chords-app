"""Infer which strings were contacted inside an already recognized strum."""

from bisect import bisect_left
from collections import Counter, defaultdict

import numpy as np
from fretboard import release
from string_sweep import apply_run


def contacts(track, frames, gaps, strokes, chords, duration, pulse, predictions):
    from joint_strums import chord_classes

    # Keep observations frozen so two inferred contacts cannot confirm each other.
    attacks = defaultdict(list)
    for start, midi, *_ in sorted(predictions, key=lambda row: row[0]):
        attacks[midi].append(start)
    groups = defaultdict(list)
    for n in track['notes']:
        groups[n['tick']].append(n)
    batches = [groups[k] for k in sorted(groups)]
    times = np.array([np.median([n['start'] for n in g]) for g in batches])
    shapes = [{n['midi'] for n in g} for g in batches]
    setup = track['setup']
    for i, present in enumerate(shapes):
        if not 2 <= len(present) < 6:
            continue
        t = times[i]
        j = round(t * 100)
        window = slice(max(0, j - 5), j + 6)
        down, up, mute = strokes[window].max(axis=0)
        if max(down, up) < 0.3 or max(down, up) <= mute:
            continue
        probabilities = chords[window].max(axis=0)
        label = int(probabilities.argmax())
        if probabilities[label] < 0.25:
            continue
        harmony = chord_classes(label)
        a, b = times.searchsorted([t - 1.6, t + 1.6])
        peers = [k for k in range(a, b) if k != i and len(shapes[k] & present) >= 2]
        if len(peers) < 2:
            continue
        positions = Counter(
            (n['midi'], n['string'], n['fret'])
            for k in peers
            for n in groups[batches[k][0]['tick']]
        )
        lo, hi = frames[:, 0].searchsorted([t - 0.045, t + 0.045])
        if hi <= lo:
            continue
        prob = gaps[window].max(axis=0)
        g = batches[i]
        # A weak bass on a subdivision may be a ringing inversion or a
        # doubled root. Require stronger evidence on a different string.
        if len(g) >= 3 and g[0]['tick'] % pulse:
            bass = min(g, key=lambda n: n['midi'])
            low = bass['midi']
            others = [n for n in g if n is not bass]
            confirmed = max(prob[n['midi'] - 21] for n in others)
            if (
                bass['string'] == max(n['string'] for n in g)
                and confirmed > prob[low - 21] + 0.1
                and (low + 12 in present or low % 12 != label % 12)
                and not bass.get('phaseReset')
                and not set(bass['techniques']) - {'letRing'}
                and prob[low - 21] < (0.5 if low % 12 == label % 12 else 0.65)
            ):
                batches[i] = others
        # Extend the observed sweep by one adjacent string only. An interior
        # gap may be an intentional mute.
        for (m, s, f), count in positions.most_common():
            g = batches[i]
            if (
                m in present
                or count < 2
                or m % 12 not in harmony
                or any(n['midi'] == m or n['string'] == s for n in g)
            ):
                continue
            if any(m in shapes[k] and abs(times[k] - t) < 0.12 for k in range(a, b)):
                continue
            if not (s == max(n['string'] for n in g) + 1 or s == min(n['string'] for n in g) - 1):
                continue
            if len(g) >= 5 and prob[m - 21] < 0.5:
                continue
            if m < min(present) and (up > down or g[0]['tick'] % pulse):
                continue
            k = int(lo + frames[lo:hi, m + 68].argmax())
            ridge = frames[k : k + 7, m - 20]
            # The second and third partials can mimic a higher string.
            # Require independent onset evidence for ambiguous weak contacts.
            if (m - 12 in present or m - 19 in present) and prob[m - 21] < 0.5:
                onset = float(frames[k, 0])
                hits = attacks[m]
                index = bisect_left(hits, onset - 0.05)
                if index == len(hits) or hits[index] > onset + 0.05:
                    continue
            if prob[m - 21] < 0.15 or frames[k, m + 68] < 0.3 or np.count_nonzero(ridge > 0.12) < 3:
                continue
            note = {
                'start': float(frames[k, 0]),
                'midi': m,
                'frame': k,
                'level': float(ridge.max()),
                'string': s,
                'fret': f,
                'techniques': [],
                'strength': float(prob[m - 21]),
                'kind': 'strum',
                'tick': g[0]['tick'],
                'ticks': min(n['ticks'] for n in g),
                'contact': True,
            }
            note['end'] = note['ridgeEnd'] = min(duration, release(frames, note))
            previous = next(
                (n for k in range(i - 1, a - 1, -1) for n in batches[k] if n['string'] == s), None
            )
            # Only a confirmed reattack on the same fret can end a sustain.
            # Keep the previous event intact until the entire grip validates.
            saved = None
            if previous and previous['midi'] == m and previous['end'] > note['start']:
                if (
                    set(previous['techniques']) - {'letRing'}
                    or len(groups[previous['tick']]) < 2
                    or prob[m - 21] < 0.35
                    or note['start'] - previous['start'] < 0.12
                ):
                    continue
                saved = previous.copy()
                previous['end'] = note['start']
                previous['physicalSeconds'] = previous['end'] - previous['start']
                previous['ticks'] = min(previous['ticks'], note['tick'] - previous['tick'])
            if not apply_run(batches, i, i + 1, {i: [*g, note]}, setup, duration):
                if saved:
                    previous.clear()
                    previous.update(saved)
            else:
                break
    track['notes'] = sorted((n for g in batches for n in g), key=lambda n: n['start'])
