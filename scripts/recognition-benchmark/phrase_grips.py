"""Vote on whole fingerings at matching positions in recurring strumming phrases."""

from collections import Counter, defaultdict

from notation import written_bars
from phrase_evidence import playable
from score import validate
from stroke_decisions import pulses


def consensus(groups, rows, pulse, dead):
    ticks = sorted(groups)
    m = {t: frozenset(n['midi'] for n in groups[t]) for t in ticks}
    phases = defaultdict(list)
    for t in ticks:
        phases[t % pulse].append(t)
    for t in ticks:
        if (
            t in dead
            or len(m[t]) < 2
            or len(m[t]) != len(groups[t])
            or t not in rows
            or not all(n.get('arranged') and not n['techniques'] for n in groups[t])
        ):
            continue
        candidates = []
        for u in phases[t % pulse]:
            if u in dead or u == t or len(m[u] & m[t]) < 2:
                continue
            # Compare two beats either side, excluding the chord being decided.
            same = total = 0
            for offset in range(-8, 9):
                if offset == 0:
                    continue
                dt = offset * pulse // 4
                a = m.get(t + dt, frozenset())
                b = m.get(u + dt, frozenset())
                same += len(a & b)
                total += len(a | b)
            if same >= 6 and same > 0.5 * total:
                candidates.append((same / total, u))
        if len(candidates) < 2:
            continue
        peers = [u for _, u in sorted(candidates, reverse=True)[:5]]
        common = Counter(m[u] for u in peers)
        best, count = common.most_common(1)[0]
        if count * 2 <= len(peers) or best == m[t]:
            continue
        r = rows[t]
        # Preserve narrow brushes and locally repeated full strokes.
        if best - m[t] and len(m[t]) < 3 and r.sweep <= 0.35:
            continue
        if not best - m[t] and r.sweep > 0.35 and r.polyphony() >= len(m[t]):
            continue
        if (
            len(best) < len(m[t])
            and len(m[t]) >= 5
            and any(m.get(t + d * pulse // 4) == m[t] for d in [-2, -1, 1, 2])
        ):
            continue
        if best < m[t] and len(m[t] - best) >= 2 and r.polyphony() >= len(best):
            continue
        if best > m[t] and len(m[t]) >= 4 and r.polyphony() < len(best):
            continue
        yield t, next(u for u in peers if m[u] == best)


def refinger(groups, g, peer, occupied, *, allow_unison=False, keep_strings=False):
    shape = [(n['midi'], n['string'], n['fret']) for n in peer]
    if len({s for _, s, _ in shape}) != len(peer):
        return
    if not allow_unison and len({m for m, _, _ in shape}) != len(peer):
        return
    original = {n['midi']: n for n in g}
    sources = {n['string']: n for n in g} if keep_strings else {}
    anchor = min(g, key=lambda n: n['end'])
    new = []
    for m, s, f in shape:
        if m not in original and (anchor['tick'], m) in occupied:
            return
        n = sources.get(s, original.get(m, anchor)).copy()
        if keep_strings and s not in sources:
            n['techniques'] = []
        n.update(string=s, fret=f, midi=m)
        for field in ('pitch', 'positions', 'rhythmGrip'):
            n.pop(field, None)
        new.append(n)
    new.sort(key=lambda n: n['start'])
    for n in new:
        for h in groups.values():
            if h is g:
                continue
            for u in h:
                if u['string'] == n['string'] and (
                    (u['start'] < n['end'] and u['end'] > n['start'])
                    or (u['tick'] < n['tick'] + n['ticks'] and u['tick'] + u['ticks'] > n['tick'])
                ):
                    return
    if playable(groups, g, new, new):
        return new


def review(score, index, gaps, strums):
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
    # Freeze all votes before changing any fingering.
    changes = [
        (t, groups[u]) for t, u in consensus(groups, rows, pulse, set(tr.get('deadStrokes', ())))
    ]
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
