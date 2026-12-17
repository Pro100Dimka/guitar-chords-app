"""Experimental second pass on the frozen, audio-derived FreeTune score."""
from collections import defaultdict
from functools import lru_cache
from itertools import combinations
import json
from pathlib import Path
import sys

import numpy as np

from chord_spectrum import fit_attack
from fretboard import hand, release
from notation import written_bars
from score import validate


@lru_cache(maxsize=4096)
def positions(pitches, tuning, capo):
    """Enumerate physically playable, non-crossing grips for sounding pitches."""
    out = []
    for strings in combinations(range(6), len(pitches)):
        frets = [-1]*6
        for s, m in zip(strings, pitches):
            f = m-tuning[s]-capo
            if not 0 <= f <= 24-capo:
                break
            frets[s] = f
        else:
            fingers = hand(tuple(frets))
            if fingers:
                stopped = [f for f in frets if f > 0]
                stretch = max(stopped)-min(stopped) if stopped else 0
                skipped = strings[-1]-strings[0]+1-len(strings)
                cost = .12*skipped+.04*stretch+.04*fingers[0]+.03*max(0,max(frets)-12)
                out.append((tuple(frets), cost))
    return tuple(out)


def grip_path(observations, tuning, capo):
    # Reward shared placements, but allow the entire shape to change at once.
    states = [(0., None, [])]
    for i, obs in enumerate(observations):
        weights = defaultdict(float)
        for j in range(max(0,i-3), min(i+4,len(observations))):
            for m, value in observations[j].items():
                weights[m] += value/(1+abs(i-j))
        pool = sorted(sorted(weights, key=lambda m: -weights[m])[:7])
        candidates = []
        for size in range(2, min(6,len(pool))+1):
            for chord in combinations(pool, size):
                support = sum(obs.get(m, 0)+.4*weights[m]-.46 for m in chord)
                for shape, cost in positions(chord, tuning, capo):
                    candidates.append((support-cost, shape))
        if not candidates:
            return []
        next_states = []
        for score, shape in sorted(candidates, reverse=True)[:24]:
            best, path = -float('inf'), None
            for prev, old, history in states:
                changes = sum(a != b for a,b in zip(shape, old)) if old else 0
                move = min(1.1, changes*.34)
                if prev+score-move > best:
                    best, path = prev+score-move, history
            next_states.append((best, shape, path+[shape]))
        states = sorted(next_states, reverse=True)[:12]
    return states[0][2]


def sweep(values, direction):
    """Best contiguous contact interval, allowing silent or muted interior strings."""
    best, chosen = -float('inf'), ()
    for lo in range(6):
        for hi in range(lo,6):
            picked = tuple(i for i in range(lo,hi+1) if i in values and values[i] > -.2)
            if not picked:
                continue
            score = sum(values.get(i, -.15) for i in range(lo,hi+1))
            score -= .1*max(0, direction)*lo + .1*max(0, -direction)*(5-hi)
            if score > best:
                best, chosen = score, picked
    return chosen


def refine(groups, setup, audio, frames, strums, pitches):
    tuning, capo = tuple(setup['tuning']), setup['capo']
    times = [float(np.median([n['start'] for n in g])) for g in groups]
    observations, features = [], []
    for t, g in zip(times, groups):
        j = round(t*100)
        sl = slice(max(0,j-6), j+7)
        onset = pitches[sl].max(axis=0)
        stroke = strums[sl, :2].max(axis=0)
        present = {n['midi'] for n in g}
        pool = sorted(present | {int(m)+34 for m in np.flatnonzero(onset[13:68] >= .25)})
        fit = fit_attack(audio, t, pool)
        observations.append({m: float(onset[m-21])+.25*(m in present) for m in pool})
        features.append((onset, stroke, fit))
    path = grip_path(observations, tuning, capo)
    for i, shape in enumerate(path):
        if not ((i and path[i-1] == shape) or (i+1 < len(path) and path[i+1] == shape)):
            continue
        onset, stroke, fit = features[i]
        if max(stroke) < .3 or not fit:
            continue
        g = groups[i]
        if len(g) == 1:
            continue
        current = {n['midi']: n for n in g}
        mapping = {s: tuning[s]+capo+f for s,f in enumerate(shape) if f >= 0}
        if not current.keys() <= set(mapping.values()):
            continue
        values, extra = {}, {}
        t = times[i]
        for s, m in mapping.items():
            level, growth = fit.get(m, (0., 0.))
            prob = float(onset[m-21])
            lo, hi = frames[:,0].searchsorted([t-.045,t+.045])
            if lo < 1 or hi <= lo or hi >= len(frames):
                continue
            k = int(lo+frames[lo:hi,m+68].argmax())
            attack = float(frames[k,m+68])
            ridge = frames[k:k+7,m-20]
            change = min(1., growth/(level+.05))
            # Compare each string with its own attacks on this grip. A loud
            # sustained bass can dominate the spectrum long after the pick.
            peers = [features[k][0][m-21] for k in range(max(0,i-4),min(i+5,len(path)))
                     if k != i and path[k] == shape]
            deficit = max(0., float(max(peers))-prob)
            repeated = i > 0 and any(n['midi'] == m and n['ridgeEnd'] > t
                                     for n in groups[i-1])
            values[s] = prob+.5*attack+.35*change-.9
            if repeated and m in current and change < .5 and prob < .6:
                values[s] -= deficit*(1-change)
            if m in current:
                continue
            if (prob < .35 or attack < .3 or np.count_nonzero(ridge > .15) < 3
                    or growth < .04 or level < .05):
                continue
            start = float(frames[k,0])
            n = dict(midi=m, start=start, frame=k, level=float(ridge.max()),
                     strength=.5*prob+.5*attack, onset=attack, gain=1., recovered=True,
                     rise=float(ridge.max()-frames[max(0,k-6):k,m-20].min()),
                     techniques=[], kind='strum', tick=g[0]['tick'],
                     ticks=min(n['ticks'] for n in g))
            n['end'] = n['ridgeEnd'] = release(frames,n)
            extra[m] = n
        touched = sweep(values, float(stroke[0]-stroke[1]))
        chosen = []
        for s, m in mapping.items():
            n = current.get(m)
            if n is None:
                if s not in touched or m not in extra or values[s] < 0:
                    continue
                n = extra[m]
            elif (s not in touched and values.get(s, 1) < 0 and not n.get('phaseReset')
                  and not (n['gain'] >= 2 and n['rise'] >= .2)
                  and n['strength'] < .75):
                continue
            chosen.append(dict(n, string=6-s, fret=shape[s]))
        if chosen:
            yield i, chosen


def apply_run(groups, a, b, proposal, setup, duration):
    # Keep neighboring sustains intact. Reject conflicting replacements.
    trial = [[dict(n) for n in proposal.get(i, groups[i])] for i in range(a,b)]
    active = {}
    for i in range(a-1,-1,-1):
        for n in groups[i]:
            active.setdefault(n['string'], n)
        if len(active) == 6:
            break
    limits = {}
    for i in range(b,len(groups)):
        for n in groups[i]:
            limits.setdefault(n['string'], n)
        if len(limits) == 6:
            break
    for g in reversed(trial):
        for n in g:
            nxt = limits.get(n['string'])
            if nxt:
                n['end'] = min(n['end'], nxt['start'])
                n['ticks'] = min(n['ticks'], nxt['tick']-n['tick'])
            if n['end'] <= n['start'] or n['ticks'] <= 0:
                return False
            n['physicalSeconds'] = n['end']-n['start']
            limits[n['string']] = n
    check = [*active.values(), *(n for g in trial for n in g)]
    # Include the following notes until the last reviewed release.
    until = max(n['end'] for g in trial for n in g)
    for g in groups[b:]:
        if min(n['start'] for n in g) >= until:
            break
        check.extend(g)
    try:
        validate(dict(clock=None, duration=duration, tracks=[
            dict(setup=setup, notes=sorted(check, key=lambda n:n['start']))]))
    except ValueError:
        return False
    for s, old in active.items():
        if s in limits and old['tick']+old['ticks'] > limits[s]['tick']:
            return False
    groups[a:b] = trial
    return True


def triad_subset(pitches):
    classes = {m % 12 for m in pitches}
    return any(classes <= {root, (root+third) % 12, (root+7) % 12}
               for root in classes for third in (3, 4))


def insert_string(groups, i, note, setup, duration):
    group = groups[i]
    ordered = sorted([*group, note], key=lambda n: n['midi'])
    pitches = tuple(n['midi'] for n in ordered)
    choices = positions(pitches, tuple(setup['tuning']), setup['capo'])

    def cost(pair):
        shape, value = pair
        return value + sum(shape[6-n['string']] != n['fret'] for n in group)

    for shape, _ in sorted(choices, key=cost):
        slots = [(6-s, f) for s, f in enumerate(shape) if f >= 0]
        trial = [dict(n, string=s, fret=f) for n, (s, f) in zip(ordered, slots)]
        # Do not shorten an existing note to accommodate a new fingering.
        if any(r['string'] == n['string'] and (n['end'] > r['start'] or
               n['tick']+n['ticks'] > r['tick']) for n in trial if not n.get('spectralGrip')
               for later in groups[i+1:] for r in later):
            continue
        if apply_run(groups, i, i+1, {i: trial}, setup, duration):
            return True
    return False


def restore_strings(track, audio, frames, gaps, strums, duration):
    by_tick = defaultdict(list)
    for n in track['notes']:
        by_tick[n['tick']].append(n)
    groups = [by_tick[k] for k in sorted(by_tick)]
    times = np.array([np.median([n['start'] for n in g]) for g in groups])
    # Freeze observations: a recovered string must not seed further additions.
    shapes = [{n['midi'] for n in g} for g in groups]
    for i, group in enumerate(groups):
        if not 2 <= len(group) < 6:
            continue
        t = times[i]
        j = round(t*100)
        window = slice(max(0, j-5), j+6)
        if strums[window, :2].max(initial=0) < .3:
            continue
        lo, hi = times.searchsorted([t-1.5, t+1.5])
        peers = [k for k in range(lo, hi) if k != i and len(shapes[k]) >= 2
                 and shapes[k] & shapes[i]]
        if len(peers) < 2:
            continue
        # Only supplement an observed grip. Never invent its bass or
        # force a complex chord into a major/minor shape.
        pool = {m for k in peers if len(shapes[k] & shapes[i]) >= 2
                for m in shapes[k]} - shapes[i]
        prob = gaps[window].max(axis=0)
        options = sorted(m for m in pool if min(shapes[i]) < m <= 88 and prob[m-21] >= .05)
        if not options:
            continue
        fit = fit_attack(audio, t, sorted(shapes[i]) + options)
        left, right = frames[:, 0].searchsorted([t-.045, t+.045])
        if right <= left:
            continue
        for m in sorted(options, key=lambda m: -prob[m-21]):
            level, growth = fit.get(m, (0., 0.))
            if level < .08 or growth < .05 or not triad_subset(shapes[i] | {m}):
                continue
            if any(m in shapes[k] and abs(times[k]-t) < .12
                   for k in range(lo, hi)):
                continue
            k = int(left + frames[left:right, m+68].argmax())
            ridge = frames[k:k+7, m-20]
            if frames[k, m+68] < .3 or np.count_nonzero(ridge > .15) < 3:
                continue
            note = dict(start=float(frames[k, 0]), midi=m, frame=k, level=float(ridge.max()),
                        techniques=[], strength=float(prob[m-21]), kind='strum',
                        tick=group[0]['tick'], ticks=min(n['ticks'] for n in group),
                        recovered=True, spectralGrip=True)
            note['end'] = note['ridgeEnd'] = min(duration, release(frames, note))
            if insert_string(groups, i, note, track['setup'], duration):
                break
    track['notes'] = sorted((n for g in groups for n in g), key=lambda n: n['start'])


def revise(score, data, strums, predictions):
    validate(score)
    if not score['clock']:
        return score
    if not (len(score['tracks']) == len(strums) == len(predictions)
            == len(data['heads']) == len(data['guitars'])):
        raise ValueError('Expected matched guitar tracks')
    for j, track in enumerate(score['tracks']):
        count = (len(data['guitars'][j])+159)//160
        if predictions[j].shape != (count, 88) or strums[j].shape != (count, 3):
            raise ValueError('Expected corresponding 100 Hz activations')
        by_tick = defaultdict(list)
        for n in track['notes']:
            by_tick[n['tick']].append(n)
        groups = [by_tick[k] for k in sorted(by_tick)]
        dense = [len(g) >= 2 for g in groups]
        a = 0
        while a < len(groups):
            if not dense[a]:
                a += 1
                continue
            b = a+1
            while (b < len(groups) and groups[b][0]['start']-groups[b-1][0]['start'] < .65
                   and (dense[b] or (b+1 < len(groups) and dense[b+1]))):
                b += 1
            if sum(dense[a:b]) >= 3:
                changes = {a+i:g for i,g in refine(groups[a:b], track['setup'],
                           data['guitars'][j], data['heads'][j], strums[j], predictions[j])}
                if changes:
                    apply_run(groups, a, b, changes, track['setup'], score['duration'])
            a = b
        track['notes'] = sorted((n for g in groups for n in g), key=lambda n:n['start'])
        track['bars'] = written_bars(track['notes'], score['clock']['bars'])
    validate(score)
    return score


if __name__ == '__main__':
    base, source, strums, output, *tracks = sys.argv[1:]
    with np.load(source) as data:
        features = {k:data[k] for k in ('guitars','heads')}
    score = revise(json.loads(Path(base).read_bytes()), features, np.load(strums),
                   [np.load(track) for track in tracks])
    Path(output).write_text(json.dumps(score, ensure_ascii=False, allow_nan=False), encoding='utf8')
