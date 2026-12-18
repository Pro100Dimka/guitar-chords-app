"""Review distorted fifths and recurring open strings in arranged rhythm parts."""

from collections import Counter, defaultdict

import numpy as np
from fretboard import RATE
from notation import written_bars
from phrase_grips import refinger
from score import validate
from stroke_decisions import pulses


def spectrum(x, t):
    k = round(t * RATE)
    n = 2048
    if k < n or k + n > len(x):
        return np.zeros(8193)
    a, b = np.abs(np.fft.rfft(x[k - n : k + n].reshape(2, n) * np.hanning(n), 16384))
    return np.maximum(b - a, 0)


def hz(m):
    return 440 * 2 ** ((m - 69) / 12)


def evidence(y, f):
    # Compare partials with local floor
    centers = np.rint(np.asarray(f) * 16384 / RATE).astype(int).clip(20, len(y) - 21)
    peak = np.maximum.reduce([y[centers + j] for j in range(-3, 4)])
    floor = (y[centers - 15] + y[centers + 15]) * 0.5
    return np.maximum(peak - floor, 0) / (peak + 0.06 * y.max() + 1e-8)


def proposals(groups, rows, x, pulse):
    shapes = defaultdict(list)
    allchords = {}
    for t, g in groups.items():
        h = tuple(sorted(n['midi'] for n in g))
        if len(g) >= 2 and h[0] + 7 in h and not any(n['techniques'] for n in g):
            allchords[t] = h
            if h[0] + 12 in h and all(n.get('arranged') for n in g):
                shapes[h[0]].append((t, h))
    sustained = defaultdict(Counter)
    for t, h in allchords.items():
        if len(h) < 3:
            continue
        for n in groups[t]:
            if n['fret'] == 0 and n['midi'] >= h[0] + 9:
                sustained[n['midi']][h[0]] += 1
    for root, items in shapes.items():
        bare = (root, root + 7, root + 12)
        a, b = hz(root), hz(root + 7)
        # 2*b-a nearly coincides with the octave of a normal fifth.
        # It cannot independently establish that the chord is distorted.
        mix = np.array([a + b, b - a, 2 * a - b, 2 * a + b])
        for t, h in items:
            if t not in rows:
                continue
            r = rows[t]
            nearby = Counter(other for u, other in items if t != u and abs(t - u) <= pulse * 8)
            if not nearby:
                continue
            y = spectrum(x, r.time)
            if y.max() <= 1e-5:
                continue
            others = Counter(
                u for j, u in allchords.items() if abs(j - t) <= pulse * 8 and u[0] != root
            )
            if not others:
                continue
            power = sum(c for u, c in others.items() if set(u) <= {u[0], u[0] + 7, u[0] + 12})
            # f1 + f2 for a fifth is close to a major tenth. Check independent
            # partials of both thirds before dropping either doubled string.
            if (
                set(h) <= set(bare) | {root + 4, root + 16}
                and root + 16 in h
                and power * 2 > others.total()
                and evidence(y, mix).max() > 0.4
                and (
                    root + 4 not in h
                    or (evidence(y, hz(root + 4) * np.array([1, 3, 5])) > 0.4).sum() < 2
                )
                and (evidence(y, hz(root + 16) * np.arange(3, 7)) > 0.4).sum() < 2
            ):
                yield t, [n for n in groups[t] if n['midi'] in bare]
                continue
            for m, votes in sustained.items():
                if m in h or m <= root + 7 or sum(c >= 3 for c in votes.values()) < 3:
                    continue
                if not (h == bare or root + 16 in h) or not votes[root]:
                    continue
                # Anchor across at least two other grips in the surrounding phrase.
                if len({u[0] for u in others if m in u}) < 2:
                    continue
                options = Counter(other for _, other in items if m in other and len(other) > 3)
                if not options:
                    continue
                alt, count = options.most_common(1)[0]
                if count < 3 or len(alt) > len(bare) + 2:
                    continue
                if len(set(alt) - set(h)) > 1 and nearby[alt] < 2:
                    continue
                if abs(hz(m) - (a + b)) < 6:
                    continue
                q = evidence(y, hz(m) * np.arange(1, 6))
                if (q > 0.4).sum() >= 2 or r.pitches[m - 21] > 0.25:
                    peer = min((u for u, shape in items if shape == alt), key=lambda u: abs(u - t))
                    yield t, groups[peer]
                    break


def review(score, index, audio, gaps, strums):
    clock = score.get('clock')
    if not clock or not clock['pulseTicks'] or clock['pulseTicks'] % 4:
        return 0
    pulse = clock['pulseTicks']
    rows = {r.tick: r for b in clock['bars'] for r in pulses(b, pulse // 4, gaps, strums)}
    tr = score['tracks'][index]
    groups = defaultdict(list)
    for n in tr['notes']:
        groups[n['tick']].append(n)
    occupied = {
        (n['tick'], n['midi'])
        for j, other in enumerate(score['tracks'])
        if j != index
        for n in other['notes']
    }
    dead = set(tr.get('deadStrokes', ()))
    changes = list(
        proposals({t: g for t, g in groups.items() if t not in dead}, rows, audio, pulse)
    )
    count = 0
    for t, peer in changes:
        new = refinger(groups, groups[t], peer, occupied)
        if new:
            groups[t] = new
            count += 1
    if count:
        tr['notes'] = [n for t in sorted(groups) for n in groups[t]]
        tr['bars'] = written_bars(tr['notes'], clock['bars'])
        validate(score)
    return count
