"""Estimate strum contacts from recurring top voices and local pitch attacks."""

from collections import Counter, defaultdict

import numpy as np
from notation import written_bars
from phrase_grips import refinger
from score import validate


def choose(hits, pulse):
    ticks = sorted(hits)
    counts = Counter(hits.values())
    known = [s for s, c in counts.items() if c >= 3 and len(s) >= 4]
    drones = Counter(
        h[-1]
        for h in hits.values()
        if len(h) >= 4
        and h[0] + 7 in h
        and h[0] + 12 in h
        and (h[-1] - h[0]) % 12 not in (0, 3, 4, 7)
    )
    for j, t in enumerate(ticks):
        g = hits[t]
        if not 3 <= len(g) <= 6:
            continue
        near = [
            hits[u] for u in ticks[max(0, j - 24) : j + 25] if abs(u - t) <= 8 * pulse and u != t
        ]
        wide = [h for h in near if len(h) >= 4]
        if len(wide) < len(near) / 3 or len(wide) < 4:
            continue
        # Stable common high voice over several chord changes
        tops = Counter(h[-1] for h in wide)
        top, n = tops.most_common(1)[0]
        if len(g) >= 4:
            # Close the interior of a chord if the same outer strings are struck.
            inner = [
                s
                for s in known
                if s[0] == g[0]
                and s[-1] == g[-1]
                and len(s) == len(g)
                and len(set(s) & set(g)) >= len(g) - 1
                and counts[s] > counts[g] * 2
                and near.count(s) >= 2
            ]
            if inner:
                yield t, max(inner, key=lambda s: counts[s])
                continue
        if drones[top] < 3 or drones[top] * 4 < sum(
            c for s, c in counts.items() if len(s) >= 4 and s[-1] == top
        ):
            continue
        if n * 2 < len(wide) or len({h[0] for h in wide if h[-1] == top}) < 2:
            continue
        opts = [
            s
            for s in known
            if s[0] == g[0]
            and s[-1] == top
            and s[0] + 7 in s
            and s[0] + 12 in s
            and len(set(s) & set(g)) >= 2
        ]
        if not opts:
            continue
        best = max(opts, key=lambda s: counts[s])

        if best != g:
            yield t, best


def attack(g, pr, gaps, strums):
    start = min(n['start'] for n in g)
    k = round(start * 100)
    a = gaps[max(0, k - 5) : k + 6].max(0, initial=0)
    sweep = strums[max(0, k - 5) : k + 6, :2].max(initial=0)
    return a, sweep, set(map(int, pr[abs(pr[:, 0] - start) < 0.055, 1]))


def review(score, index, predictions, gaps, strums):
    if not score.get('clock') or not len(predictions):
        return 0
    tr = score['tracks'][index]
    pulse = score['clock']['pulseTicks']
    groups = defaultdict(list)
    for n in tr['notes']:
        groups[n['tick']].append(n)
    dead = set(tr.get('deadStrokes', ()))
    hits = {t: tuple(sorted(n['midi'] for n in g)) for t, g in groups.items() if t not in dead}
    occupied = {
        (n['tick'], n['midi'])
        for j, other in enumerate(score['tracks'])
        if j != index
        for n in other['notes']
    }
    requests = {}
    keep = set()
    pr = np.asarray(predictions)
    for t, h in choose(hits, pulse):
        g = groups[t]
        if len(set(hits[t])) != len(g):
            continue
        if (
            len(h) == len(g)
            and h[0] == hits[t][0]
            and h[-1] == hits[t][-1]
            and len(set(h) - set(hits[t])) == 1
        ):
            pitch = next(iter(set(h) - set(hits[t])))
            old = [n for n in g if n['midi'] not in h]
            if (
                len(old) == 1
                and abs(pitch - old[0]['midi']) <= 2
                and not any(set(n['techniques']) - {'letRing'} for n in g)
            ):
                fret = old[0]['fret'] + pitch - old[0]['midi']
                if 0 <= fret <= 24 - tr['setup']['capo']:
                    keep.add(t)
                    requests[t] = [dict(n, midi=pitch, fret=fret) if n is old[0] else n for n in g]
                continue
        if any(n['techniques'] for n in g):
            continue
        a, sweep, heard = attack(g, pr, gaps, strums)
        if len(h) > len(g) and sweep < 0.3 and len(heard & set(h)) < 2 and (a > 0.3).sum() < 3:
            continue
        peers = [u for u, s in hits.items() if s == h]
        source = min(peers, key=lambda u: abs(t - u))
        requests[t] = groups[source]
    tune = [m + tr['setup']['capo'] for m in tr['setup']['tuning']]
    ticks = sorted(hits)
    for j, t in enumerate(ticks):
        g = groups[t]
        if (
            t in requests
            or not 3 <= len(g) < 6
            or any(set(n['techniques']) - {'letRing'} for n in g)
        ):
            continue
        a, sweep, heard = attack(g, pr, gaps, strums)
        if len(heard & set(hits[t])) < 2 or (sweep < 0.3 and (a > 0.3).sum() < 3):
            continue
        peers = [
            u
            for u in ticks[max(j - 8, 0) : j + 9]
            if 0 < abs(u - t) <= 2 * pulse and len(set(hits[u]) & set(hits[t])) >= 2
        ]
        if len(peers) < 2:
            continue
        strings = {n['string'] for n in g}
        for s in range(max(strings) + 1, min(strings) - 1, -1):
            if s > 6 or s in strings:
                continue
            m = tune[6 - s]
            if m not in heard or m in hits[t]:
                continue
            if m + 12 not in hits[t]:
                continue
            votes = sum(
                np.any((abs(pr[:, 0] - groups[u][0]['start']) < 0.055) & (pr[:, 1] == m))
                for u in peers
            )
            if 21 <= m <= 108 and a[m - 21] > 0.25 and votes * 2 > len(peers) and votes >= 2:
                requests[t] = g + [{'midi': m, 'string': s, 'fret': 0}]
                keep.add(t)
                break
    changed = 0
    for t, peer in requests.items():
        new = refinger(groups, groups[t], peer, occupied, allow_unison=True, keep_strings=t in keep)
        if new:
            groups[t] = new
            changed += 1
    if changed:
        tr['notes'] = [n for t in sorted(groups) for n in groups[t]]
        tr['bars'] = written_bars(tr['notes'], score['clock']['bars'])
        validate(score)
    return changed
