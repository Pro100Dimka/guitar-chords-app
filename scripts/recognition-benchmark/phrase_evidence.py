"""Check dense accompaniment against recurring audio and independent pitch evidence."""

from collections import Counter, defaultdict

import numpy as np
from drive_attacks import apply_edits
from fretboard import hand
from notation import written_bars
from score import validate
from stroke_decisions import pulses
from weak_strums import impact


def scale(pr):
    hist = np.bincount(
        pr[:, 1].astype(int) % 12, weights=np.clip(pr[:, 2] - pr[:, 0], 0.05, 0.5), minlength=12
    )
    scales = [{(n + j) % 12 for n in [0, 2, 4, 5, 7, 9, 11]} for j in range(12)]

    weights = np.sqrt(hist)
    ranked = sorted((sum(weights[m] for m in sorted(s)), sorted(s)) for s in scales)
    best, pitches = ranked[-1]
    if (
        len(pr) < 32
        or np.count_nonzero(hist) < 6
        or best < 0.8 * weights.sum()
        or best - ranked[-2][0] < 0.01 * weights.sum()
    ):
        return None
    return set(pitches)


def prune(group, allowed, pr, gaps, occupied, capo):
    if not allowed or len(group) < 2 or not any(n['midi'] % 12 in allowed for n in group):
        return group
    keep = []
    for n in group:
        m = n['midi']
        if m % 12 in allowed or n['techniques'] or not 21 <= m < 21 + gaps.shape[1]:
            keep.append(n)
            continue
        t = n['start']
        frame = round(t * 100)
        nearby = pr[abs(pr[:, 0] - t) < 3, 1].astype(int)
        # Preserve a repeated local alteration, even in a different global key.
        if (
            len(nearby) < 4
            or np.count_nonzero(nearby % 12 == m % 12) >= 2
            or m in pr[abs(pr[:, 0] - t) < 0.065, 1]
            or gaps[max(0, frame - 5) : frame + 6, m - 21].max(initial=0) > 0.25
        ):
            keep.append(n)
            continue
        # A forced fifth can actually be a sixth in an inverted chord.
        attacks = set(pr[abs(pr[:, 0] - t) < 0.065, 1])
        options = [p for p in (m - 1, m + 1) if p in attacks and p % 12 in allowed]
        if len(options) == 1:
            pitch = options[0]
            fret = n['fret'] + pitch - m
            if (
                0 <= fret <= 24 - capo
                and (n['tick'], pitch) not in occupied
                and all(u['midi'] != pitch for u in group + keep)
            ):
                fixed = dict(n, midi=pitch, fret=fret)
                fixed.pop('pitch', None)
                fixed.pop('positions', None)
                keep.append(fixed)
                continue
        if not attacks or len(options) > 1:
            keep.append(n)
    return keep if keep and any(n['midi'] % 12 in allowed for n in keep) else group


def fingerprints(x, ts):
    # Correlate local changes in timbre across the surrounding beat.
    buf = []
    for y in [x.mean(1), np.diff(x, axis=1)[:, 0] * 0.5]:
        f = np.lib.stride_tricks.sliding_window_view(y, 960)[::160]
        out = []
        for j in range(0, len(f), 1024):
            z = np.abs(np.fft.rfft(f[j : j + 1024] * np.hanning(960))) ** 2
            out.append(np.log1p(10 * np.add.reduceat(z, np.arange(3, 145, 3), axis=1)[:, :-1]))
        t = np.concatenate(out)
        k = np.rint(ts * 100).astype(int) - 3
        z = (
            t[np.clip(k[:, None] + np.arange(-8, 12), 0, len(t) - 1)]
            .reshape(len(ts), 4, 5, -1)
            .mean(2)
        )
        buf.append(z - z.mean(2, keepdims=True))
    enc = np.concatenate(buf, axis=2)
    enc = enc - enc.mean(0)
    enc = np.concatenate([enc, enc - enc.mean(1, keepdims=True)], 2).reshape(len(ts), -1)
    enc /= np.linalg.norm(enc, axis=1, keepdims=True) + 1e-6
    return enc


def neighbours(x, bars):
    ts = np.array([r.time for bar in bars for r in bar])
    d = fingerprints(x, ts).astype(np.float32)
    ctx = np.lib.stride_tricks.sliding_window_view(np.pad(d, ((2, 2), (0, 0))), 5, axis=0).reshape(
        len(d), -1
    )
    bins = defaultdict(list)
    for j, key in enumerate((len(bar), k) for bar in bars for k in range(len(bar))):
        bins[key].append(j)
    for ids in bins.values():
        if len(ids) < 5:
            continue
        ix = np.asarray(ids)
        window = ctx[ix]
        for a in range(0, len(ix), 128):
            batch = ix[a : a + 128]
            sim = window[a : a + 128] @ window.T / 5
            sim[abs(ts[batch, None] - ts[ix]) < 1] = -1
            for j, values in zip(batch, sim):
                order = np.argsort(-values)[:4]
                if values[order[1]] >= 0.35 and values[order[-1]] >= 0:
                    yield j, ix[order], values[order]


def proposals(stereo, bars, groups, step):
    rows = [r for bar in bars for r in bar]

    def chord(t):
        return {n['midi'] for n in groups.get(t, ())}

    for j, others, sim in neighbours(stereo, bars):
        r = rows[j]
        t = r.tick
        left, right = chord(t - step), chord(t + step)
        if len(left & right) < 2:
            continue
        current = groups.get(t, [])
        if any(n['techniques'] for g in [groups[t - step], current, groups[t + step]] for n in g):
            continue
        peers = [chord(rows[u].tick) for u in others]
        if current:
            if (
                len(current) > 1
                and left == right
                and chord(t) <= left
                and not any(peers)
                and sim[2] >= 0.35
                and r.sweep < 0.35
                and r.pitches.max() < 0.35
                and not (chord(t - 2 * step) and chord(t + 2 * step))
                and all(n.get('arranged') for n in current)
            ):
                yield r, set()
            continue
        votes = Counter(m for peer, s in zip(peers, sim) if s >= 0.35 for m in peer)
        common = {m for m in left & right if votes[m] >= 2}
        if len(common) >= 4 and (
            any(r.pitches[m - 21] > 0.25 for m in common)
            or max(impact(ch, r.time) for ch in stereo.T) >= 1.25
        ):
            yield r, common


def playable(groups, group, new, changed):
    lo = min(n['start'] for n in changed)
    hi = max(n['end'] for n in changed)
    active = [
        u for g in groups.values() if g is not group for u in g if u['start'] < hi and u['end'] > lo
    ] + new
    for time in {u['start'] for u in active if lo <= u['start'] < hi}:
        shape = [-1] * 6
        for u in active:
            if u['start'] <= time < u['end']:
                shape[6 - u['string']] = u['fret']
        if not hand(tuple(shape)):
            return False
    return True


def review(score, index, stereo, gaps, strums, predictions):
    clock = score.get('clock')
    if (
        not clock
        or not clock['pulseTicks']
        or clock['pulseTicks'] % 4
        or stereo is None
        or len(stereo) < 960
        or not len(predictions)
    ):
        return 0, 0, 0, 0
    step = clock['pulseTicks'] // 4
    tr = score['tracks'][index]
    groups = defaultdict(list)
    for n in tr['notes']:
        groups[n['tick']].append(n)
    bars = [list(pulses(b, step, gaps, strums)) for b in clock['bars']]
    edits = []
    contacts = {}
    if len(bars) >= 5 and groups and stereo.ndim == 2 and stereo.shape[1] == 2 and any(bars):
        for r, chosen in proposals(stereo, bars, groups, step):
            edits.append((r, bool(chosen)))
            contacts[r.tick] = chosen
    added, removed = apply_edits(
        score, index, groups, step, sorted(edits, key=lambda e: e[0].tick), contacts=contacts
    )
    pr = np.asarray(predictions)
    allowed = scale(pr)
    dropped = 0
    corrected = 0
    occupied = {
        (n['tick'], n['midi'])
        for j, tr2 in enumerate(score['tracks'])
        if j != index
        for n in tr2['notes']
    }
    for t, group in groups.items():
        if t in tr.get('deadStrokes', ()):
            continue
        new = prune(group, allowed, pr, gaps, occupied, tr['setup']['capo'])
        if new == group:
            continue
        changed = [n for n in new if n not in group]
        # Check all active strings, including notes ringing into the next grip.
        if changed and not playable(groups, group, new, changed):
            continue
        groups[t] = new
        corrected += len(changed)
        dropped += len(group) - len(new)
    if dropped or corrected:
        tr['notes'] = [n for t in sorted(groups) for n in groups[t]]
        tr['bars'] = written_bars(tr['notes'], clock['bars'])
        validate(score)
    return added, removed, dropped, corrected
