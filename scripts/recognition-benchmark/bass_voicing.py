"""Check repeated arranged voicings against bass and guitar onsets."""

from collections import defaultdict

import numpy as np
from notation import written_bars
from phrase_evidence import playable, scale
from rhythm_edition import chroma
from score import validate


def lower(groups, pr, tune, bass, pulse, dead):
    runs = []
    last = None
    allowed = scale(pr)
    for t, g in sorted(groups.items()):
        if (
            t in dead
            or len(g) not in (2, 3)
            or not all(n.get('arranged') and not n['techniques'] for n in g)
        ):
            last = None
            continue
        ns = sorted(g, key=lambda n: n['midi'])
        lo, second = ns[:2]
        root = lo['midi']
        interval = second['midi'] - root
        previous = last
        last = None
        # Check a minor sixth when the lower string may be a semitone sharp.
        if len(g) == 2 and interval == 7:
            delta = -1
            if not allowed or (root + delta) % 12 not in allowed:
                continue
            s = lo['string']
            replace = lo
        # Fourth + octave can be the upper strings of a lower inversion.
        elif len(g) == 3 and interval == 5 and ns[-1]['midi'] == root + 12:
            delta = -7
            s = lo['string'] + 1
            replace = ns[2]
        else:
            last = None
            continue
        m = root + delta
        if s > 6:
            continue
        f = m - tune[6 - s]
        if not 0 <= f <= 24 or any(n['string'] == s and n is not replace for n in ns):
            continue
        key = (root, interval, s)
        if previous != key or t - runs[-1][-1][0] > pulse:
            runs.append([])
        last = key
        t0 = lo['start']
        energy = chroma(bass, t0, 27, 50)
        heard = set(map(int, pr[abs(pr[:, 0] - t0) < 0.055, 1]))
        runs[-1].append((t, replace, m, s, f, energy, heard))
    for run in runs:
        if len(run) < 3:
            continue
        m = run[0][2]
        if sum(e[m % 12] > 0.9 for *_, e, votes in run) * 2 <= len(run):
            continue
        start = groups[run[0][0]][0]['start']
        end = groups[run[-1][0]][0]['start']
        if not any(
            int(h) % 12 == m % 12
            for h in pr[(pr[:, 0] >= start - 0.35) & (pr[:, 0] <= end + 0.35), 1]
        ):
            continue
        for t, n, m, s, f, e, votes in run:
            if e[m % 12] < 0.8 or e[m % 12] <= e[n['midi'] % 12]:
                continue
            if len(groups[t]) == 2 and chroma(bass, n['start'] + 0.12, 27, 50)[m % 12] < 0.8:
                continue
            if len(groups[t]) == 2 and n['midi'] in votes:
                continue
            if (
                len(groups[t]) == 3
                and n['midi'] in votes
                and all(abs(n['string'] - u['string']) <= 2 for u in groups[t])
                and m not in votes
            ):
                continue
            yield t, n, m, s, f


def adjust(v, bass, pr, index=0):
    if bass is None or not v.get('clock') or not len(pr):
        return 0
    pr = np.asarray(pr)
    tr = v['tracks'][index]
    capo = tr['setup']['capo']
    tune = [f + capo for f in tr['setup']['tuning']]
    groups = defaultdict(list)
    for n in tr['notes']:
        groups[n['tick']].append(n)
    occupied = {
        (n['tick'], n['midi'])
        for j, other in enumerate(v['tracks'])
        if j != index
        for n in other['notes']
    }
    changed = 0
    for t, n, m, s, f in lower(
        groups, pr, tune, bass, v['clock']['pulseTicks'], set(tr.get('deadStrokes', ()))
    ):
        if f > 24 - capo or (t, m) in occupied:
            continue
        if s != n['string'] and any(
            u['string'] == s
            and (
                (u['start'] < n['end'] and u['end'] > n['start'])
                or (u['tick'] < t + n['ticks'] and u['tick'] + u['ticks'] > t)
            )
            for g in groups.values()
            for u in g
        ):
            continue
        fixed = dict(n, string=s, fret=f, midi=m)
        for field in ('pitch', 'positions'):
            fixed.pop(field, None)
        new = [fixed if u is n else u for u in groups[t]]
        if not playable(groups, groups[t], new, [fixed]):
            continue
        groups[t] = new
        changed += 1
    if changed:
        tr['notes'] = [n for t in sorted(groups) for n in groups[t]]
        tr['bars'] = written_bars(tr['notes'], v['clock']['bars'])
        validate(v)
    return changed
