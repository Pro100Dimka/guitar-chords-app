"""Review extra subdivisions and quick re-strikes at chord transitions."""

from collections import defaultdict

import numpy as np
from drive_strums import transient_curve
from fretboard import RATE
from notation import written_bars
from score import validate
from stroke_decisions import pulses


def pitches(group):
    return {n['midi'] for n in group}


def bass(group):
    return min(pitches(group)) if group else None


def fading(audio, t, width):
    start = round(t * RATE) - 2 * width
    if width < 16 or start < 0 or start + 4 * width > len(audio):
        return False
    z = audio[start : start + 4 * width].reshape(4, width)
    amp = np.linalg.norm(z, axis=1)
    high = abs(np.fft.rfft(z * np.hanning(width)))[:, width // 8 :].mean(1)
    return amp[1:3].max() < amp[0] * 1.15 and high[1:3].max() < high[0] * 1.1


def candidates(groups, out, step, audio):
    for j, (rows, hit, flux, votes, width) in enumerate(out):
        if (
            hit.mean() < 0.375
            or sum(len(groups.get(r.tick, ())) >= 2 for r in rows) < len(rows) * 0.35
        ):
            continue
        peers = [
            h for _, h, *_ in out[max(0, j - 4) : j + 5] if len(h) == len(hit) and h.mean() >= 0.375
        ]
        if len(peers) < 4:
            continue
        prior = np.mean(peers, axis=0)
        floor = np.median(flux)
        accent = np.median(flux[hit])
        if floor <= 0:
            continue
        for k, r in enumerate(rows):
            t = r.tick
            left, right = [groups.get(t + d * step, []) for d in (-1, 1)]
            old = groups.get(t, [])
            if min(len(left), len(right)) < 2 or any(n['techniques'] for n in old + left + right):
                continue
            if old:
                if len(old) < 2 or bass(old) != bass(left):
                    continue
                # A lingering stroke can still produce several pitch detections.
                tail = (
                    k > 0
                    and pitches(left) == pitches(old)
                    and flux[k - 1] > 1.5 * floor
                    and flux[k] < 0.85 * floor
                    and r.sweep < 0.2
                    and r.pitches.max() < 0.2
                    and fading(audio, r.time, width)
                )
                isolated = (
                    pitches(left) == pitches(right)
                    and t - 2 * step not in groups
                    and t + 2 * step not in groups
                    and prior[k] < 0.5
                    and flux[k] < accent
                    and r.sweep < 0.35
                    and r.pitches.max() < 0.35
                )
                if tail or isolated:
                    yield r, False
            else:
                # Two established grips either side, with a fresh attack on the outgoing grip.
                change = (
                    bass(left) != bass(right)
                    and bass(groups.get(t - 3 * step)) == bass(left)
                    and bass(groups.get(t + 3 * step)) == bass(right)
                )
                common = pitches(left) & pitches(right)
                heard = pitches(left) & votes[k]
                supported = (
                    len(heard) >= 2
                    or bass(left) in heard
                    or any(r.pitches[m - 21] > 0.25 for m in pitches(left) if 21 <= m <= 108)
                )
                if (
                    change
                    and common
                    and pitches(left) - common
                    and pitches(right) - common
                    and flux[k] > 0.7 * floor
                    and supported
                ):
                    yield r, True


def review(score, index, audio, gaps, strums, predictions):
    clock = score.get('clock')
    if not clock or not len(audio) or clock['pulseTicks'] % 4 or not len(predictions):
        return 0, 0
    step = clock['pulseTicks'] // 4
    tr = score['tracks'][index]
    groups = defaultdict(list)
    for n in tr['notes']:
        groups[n['tick']].append(n)
    if not any(n.get('arranged') for n in tr['notes']):
        return 0, 0
    curve = transient_curve(audio)
    pr = np.asarray(predictions)
    pr = pr[np.argsort(pr[:, 0])]
    out = []
    for bar in clock['bars']:
        rows = list(pulses(bar, step, gaps, strums))
        if not rows:
            continue
        duration = (bar['beats'][-1] - bar['beats'][0]) / len(rows)
        width = min(0.05, duration * 0.4)
        radius = round(200 * width)
        flux = []
        votes = []
        for r in rows:
            k = round(r.time * 200) - 3
            flux.append(curve[max(0, k - radius) : max(0, k + radius)].max(initial=0))
            lo, hi = pr[:, 0].searchsorted([r.time - width, r.time + width])
            votes.append(set(pr[lo:hi, 1]))
        out.append(
            (
                rows,
                np.array([r.tick in groups for r in rows]),
                np.array(flux),
                votes,
                round(width * RATE),
            )
        )
    return apply_edits(score, index, groups, step, list(candidates(groups, out, step, audio)))


def apply_edits(score, index, groups, step, edits, *, contacts=None):
    tr = score['tracks'][index]
    clock = score['clock']
    dead = set(tr.get('deadStrokes', ()))
    occupied = {
        (n['tick'], n['midi'])
        for j, track in enumerate(score['tracks'])
        if j != index
        for n in track['notes']
    }
    added = removed = 0
    for r, insert in edits:
        t = r.tick
        if any(t + d * step in dead for d in (-1, 0, 1)):
            continue
        left = groups.get(t - step)
        right = groups.get(t + step)
        if not left or not right:
            continue
        if not insert:
            if not any(n.get('arranged') for n in groups[t]):
                continue
            del groups[t]
            removed += 1
            continue
        if contacts is None and not any(n.get('arranged') for n in left + right):
            continue
        if contacts is not None:
            left = [n for n in left if n['midi'] in contacts[t]]
            if not left:
                continue
        if any(n['physicalSeconds'] <= 0 for n in left):
            continue
        if any((t, n['midi']) in occupied for n in left):
            continue
        end = min(n['start'] for n in right)
        # Re-picking ends the old vibration on that string. A staggered
        # following chord may already have begun on a different string.
        if end <= r.time or any(
            n['start'] >= r.time
            or n['tick'] + n['ticks'] > t + step
            or (contacts is None and n['end'] > end)
            for n in left
        ):
            continue
        if any(t - step < u < t + step for u in groups) or len({n['string'] for n in left}) != len(
            left
        ):
            continue
        if any(
            n['tick'] < t - step and (n['tick'] + n['ticks'] > t or n['end'] > r.time)
            for n in tr['notes']
        ):
            continue
        for n in left:
            length = min(end - r.time, n['physicalSeconds'])
            copy = dict(
                n,
                tick=t,
                ticks=step,
                start=r.time,
                end=min(end, r.time + length),
                physicalSeconds=length,
            )
            groups[t].append(copy)
            n['ticks'] = min(n['ticks'], step)
            n['end'] = min(n['end'], r.time)
            n['physicalSeconds'] = n['end'] - n['start']
        added += 1
    if added or removed:
        tr['notes'] = [n for t in sorted(groups) for n in groups[t]]
        tr['bars'] = written_bars(tr['notes'], clock['bars'])
        validate(score)
    return added, removed
