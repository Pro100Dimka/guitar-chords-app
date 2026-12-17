from bisect import bisect_left
from collections import Counter

import numpy as np
from fretboard import RATE, partials
from notation import written_bars


def split_overtones(upper, lower, x, y):
    """Require a quieter part repeatedly shadowing different partials of the louder one."""
    times = [n['start'] for n in lower]
    counts = Counter(n['tick'] for n in upper)
    links = []
    protected = set()
    previous = {}
    for i, n in enumerate(upper):
        s = n['string']
        if set(n['techniques']) - {'letRing'}:
            protected.update([i, previous.get(s)])
        previous[s] = i
        t = n['start']
        if counts[n['tick']] != 1 or n.get('phaseReset'):
            continue
        k = round(t * RATE)
        a, b = max(0, k - 240), k + 2160
        if np.linalg.norm(x[a:b]) >= 0.32 * np.linalg.norm(y[a:b]):
            continue
        v = partials(x, n['midi'], t)
        if v[0] <= 0 or max(v[1:]) >= 0.7 * v[0]:
            continue
        possible = []
        for j in range(bisect_left(times, t - 0.035), bisect_left(times, t + 0.035)):
            low = lower[j]
            interval = n['midi'] - low['midi']
            if interval not in (12, 19, 24, 28, 31):
                continue
            u = partials(y, low['midi'], low['start'])
            if u[0] > v[0] * 2:
                possible.append((u[0], interval))
        if possible:
            links.append((i, t, max(possible)[1]))
    rejected = set()
    for k, (i, t, _) in enumerate(links):
        near = [(at, gap) for _, at, gap in links[max(0, k - 12) : k + 13] if abs(t - at) < 2.5]
        if (
            len({at for at, _ in near}) >= 3
            and len({gap for _, gap in near}) >= 2
            and i not in protected
        ):
            rejected.add(i)
    return rejected


def review_overtones(score, guitars):
    if not score['clock'] or len(guitars) < 2:
        return
    tracks = score['tracks']
    drops = [set() for _ in tracks]
    for j, tr in enumerate(tracks):
        for k, other in enumerate(tracks):
            if j != k:
                drops[j].update(
                    split_overtones(tr['notes'], other['notes'], guitars[j], guitars[k])
                )
    for tr, indices in zip(tracks, drops, strict=True):
        if indices and len(indices) < len(tr['notes']):
            tr['notes'] = [n for i, n in enumerate(tr['notes']) if i not in indices]
            tr['bars'] = written_bars(tr['notes'], score['clock']['bars'])
