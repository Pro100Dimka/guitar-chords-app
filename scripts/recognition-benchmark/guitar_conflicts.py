"""Evidence for a local fingering conflict, partial or second guitar.

This review never deletes a note or creates a track from an ambiguous grip.
"""

from collections import defaultdict
from functools import lru_cache
from itertools import permutations

import numpy as np
from fretboard import RATE, hand, phase_reset
from grip_synthesis import BLOCK, fresh_partials


@lru_cache(maxsize=128)
def kernel(midi):
    t = np.arange(1024) / RATE
    hz = 440 * 2 ** ((midi - 69) / 12)
    return np.hanning(len(t)) * np.exp(-2j * np.pi * hz * t)


def linked(audio, start, low, high):
    """A partial tracks the lower string's phase, even while it detunes."""
    ratio = {12: 2, 19: 3, 24: 4}.get(high - low)
    i = round(start * RATE)
    if not ratio or i < 0 or i + 2048 > len(audio):
        return False
    blocks = np.lib.stride_tricks.sliding_window_view(audio[i : i + 2048], 1024)[::256]
    a, b = (blocks @ kernel(p) for p in (low, high))
    peak = np.abs(np.fft.rfft(blocks * np.hanning(1024))).max(axis=1)
    if np.any(abs(a) < 0.22 * peak) or np.any(abs(b) < 0.08 * peak) or min(peak) < 1e-6:
        return False
    phase = np.angle(b) - ratio * np.angle(a)
    return abs(np.exp(1j * phase).mean()) > 0.975 and np.linalg.norm(b) < np.linalg.norm(a)


def pan(stereo, t, midi):
    """Median L/R balance of growing harmonic peaks, ignoring sustained tails."""
    i = round(t * RATE)
    if stereo is None or i < 1280 or i + 1280 > len(stereo):
        return None
    blocks = stereo[i - 1280 : i + 1280].reshape(2, 1280, 2)
    pre, post = abs(np.fft.rfft(blocks * np.hanning(1280)[None, :, None], 4096, axis=1))
    levels = np.linalg.norm(post, axis=1)
    limit = max(1e-6, 0.075 * levels.max())
    values = []
    for h in range(1, 7):
        k = round(440 * 2 ** ((midi - 69) / 12) * h * 4096 / RATE)
        if k >= 2045:
            break
        k = k - 2 + levels[k - 2 : k + 3].argmax()
        if levels[k] < limit or levels[k] < 1.25 * np.linalg.norm(pre[k]):
            continue
        l, r = post[k]
        values.append(float((r - l) / (r + l)))
    if len(values) < 2 or np.ptp(values) > 0.45:
        return None
    return float(np.median(values))


def independent(events):
    """Find sustained pan separation with independent attacks on both sides."""
    left = [e for e in events if e[2] is not None and e[2] < -0.18]
    right = [e for e in events if e[2] is not None and e[2] > 0.18]
    if min(len(left), len(right)) < 4:
        return False
    overlap = min(max(t for t, _, _ in lane) for lane in (left, right)) - max(
        min(t for t, _, _ in lane) for lane in (left, right)
    )
    if overlap < 0.75:
        return False
    for a, b in ((left, right), (right, left)):
        if (
            len({m for t, m, p in a}) < 3
            or max(t for t, m, p in a) - min(t for t, m, p in a) < 0.75
        ):
            return False
        # A delayed copy, octave double or pitch-shifted parallel line
        # can be spatially distinct without being an independent part.
        off = {round(t * 10) for t, m, p in a if all(abs(t - u) > 0.07 for u, n, q in b)}
        if len(off) < 2:
            return False
        shifts = defaultdict(set)
        for i, (t, m, _) in enumerate(a):
            for u, n, _ in b:
                if abs(t - u) > 0.45:
                    continue
                for step in range(round((t - u) * 25) - 1, round((t - u) * 25) + 2):
                    shifts[step, m - n].add(i)
        if any(len(ids) >= 0.7 * len(a) for ids in shifts.values()):
            return False
    return True


def fingering(notes, midi, setup):
    """Compare the fixed grip with all string assignments, including crossings."""
    opens = [p + setup['capo'] for p in setup['tuning']]
    pitches = [n['midi'] for n in notes] + [midi]
    current = tuple(6 - n['string'] for n in notes)
    best = None
    for slots in permutations(range(6), len(pitches)):
        frets = [-1] * 6
        for s, m in zip(slots, pitches):
            f = m - opens[s]
            if not 0 <= f <= 24 - setup['capo']:
                break
            frets[s] = f
        else:
            grip = hand(tuple(frets))
            if not grip:
                continue
            changes = sum(x != y for x, y in zip(current, slots))
            cost = (changes > 0, changes + 0.5 * grip[0] + 0.2 * max(frets), max(frets))
            if best is None or cost < best[0]:
                best = (cost, [(6 - s, frets[s]) for s in slots])
    if not best:
        return 'blocked', []
    return ('revoice' if best[0][0] else 'free'), best[1]


def compare_parts(first, second):
    """Evaluate two existing stems without treating a pan difference as a new part."""
    result = []
    if not first or not second:
        return result
    end = min(first[-1]['start'], second[-1]['start'])
    for start in range(0, int(end), 3):
        lanes = [
            (n['start'], n['midi'], side)
            for notes, side in ((first, -1), (second, 1))
            for n in notes
            if start <= n['start'] < start + 6
        ]
        if independent(lanes):
            result.append(start)
    return result


def phrase_slots(notes, times, t, tick, midi, setup, placement):
    """Test a short extra attack against nearby written ties and physical sustains."""
    from playing_position import plan

    a, b = times.searchsorted([t - 1.5, t + 1.5])
    local = notes[a:b]
    beat = [n for n in local if n['tick'] == tick]
    if not beat:
        return None
    proposal = {
        'start': t,
        'end': t + 0.1,
        'tick': tick,
        'ticks': min(n['ticks'] for n in beat),
        'midi': midi,
        'techniques': [],
        'string': placement[0],
        'fret': placement[1],
    }
    seq = sorted([*local, proposal], key=lambda n: n['start'])
    slots = plan(seq, tuple(setup['tuning']), setup['capo'])
    if slots is None:
        return None
    return [slots[seq.index(n)] for n in beat + [proposal]]


def alternative(notes, midi, setup, options):
    from fretboard import STANDARD

    for alt in [{'tuning': [38, *STANDARD[1:]], 'capo': 0}, *options]:
        if tuple(alt['tuning']) == tuple(setup['tuning']) and alt['capo'] == setup['capo']:
            continue
        if fingering(notes, midi, alt)[1]:
            return list(alt['tuning']), alt['capo']
    return None


def review(track, audio, stereo, candidates, predictions, gaps):
    notes = track['notes']
    times = np.array([n['start'] for n in notes])
    if not notes:
        return []
    onsets = defaultdict(list)
    for t, m, _ in predictions:
        onsets[int(m)].append(t)

    def support(t, m):
        k = round(t * 100)
        g = float(gaps[max(0, k - 5) : k + 6, m - 21].max(initial=0))
        gt = any(abs(t - u) <= 0.055 for u in onsets[m])
        return g, gt

    spatial = [(t, n['midi'], pan(stereo, t, n['midi'])) for t, n in zip(times, notes)]
    evidence = []
    seen = set()
    for t, m in (
        [(n['start'], n['midi']) for n in notes]
        + list(candidates)
        + [(t, int(m)) for t, m, _ in predictions]
    ):
        if not 21 <= m <= 108:
            continue
        lo, hi = times.searchsorted([t - 0.065, t + 0.065])
        near = notes[lo:hi]
        present = next((n for n in near if n['midi'] == m), None)
        if present and t != present['start']:
            continue
        group = [n for n in near if n is not present]
        if not group:
            continue
        lower = [n for n in group if m - n['midi'] in (12, 19, 24)]
        tick = present['tick'] if present else min(group, key=lambda n: abs(n['start'] - t))['tick']
        if (tick, m) in seen:
            continue
        seen.add((tick, m))
        group = [n for n in group if n['tick'] == tick]
        if not group:
            continue
        g, gt = support(t, m)
        pitches = {n['midi'] for n in group}
        coupled = next((n for n in lower if n in group and linked(audio, t, n['midi'], m)), None)
        category = None
        tuning = None
        slots = []
        layout = None
        if coupled and g < 0.3 and not gt and not phase_reset(audio, m, t):
            high = pan(stereo, t, m)
            bass = pan(stereo, t, coupled['midi'])
            if high is None or bass is None or abs(high - bass) < 0.2:
                category = 'partial'
        if not category and coupled and present and not phase_reset(audio, m, t):
            category = 'octave'
        if not category and not present:
            layout, slots = fingering(group, m, track['setup'])
            strong = gt and g >= 0.35 and fresh_partials(audio, t, pitches, m, BLOCK)
            if layout == 'revoice' and strong:
                path = phrase_slots(notes, times, t, tick, m, track['setup'], slots[-1])
                if path and len(path) == len(group) + 1:
                    category = 'revoice'
                    slots = path
                else:
                    category = 'sustain'
            elif layout == 'blocked' and strong:
                tuning = alternative(group, m, track['setup'], track.get('alternatives', ()))
                category = 'tuning' if tuning else 'unresolved'
            elif layout == 'blocked' and (gt or g >= 0.35):
                category = 'weak'
            if category in ('unresolved', 'sustain'):
                a, b = times.searchsorted([t - 3, t + 3])
                side = pan(stereo, t, m)
                if (
                    side is not None
                    and abs(side) > 0.18
                    and any(
                        p is not None and abs(p) > 0.18 and side * p < 0 and abs(side - p) > 0.4
                        for _, _, p in spatial[lo:hi]
                    )
                    and independent(spatial[a:b])
                ):
                    category = 'voices'
        if category:
            evidence.append(
                {
                    'kind': category,
                    'midi': int(m),
                    'start': float(t),
                    'tick': tick,
                    'present': bool(present),
                    'gaps': g,
                    'gtp': gt,
                    'layout': layout,
                    'alternative': tuning,
                    'slots': slots,
                    'bass': coupled['midi'] if coupled else None,
                    'grip': [(n['midi'], n['string'], n['fret']) for n in group],
                }
            )
    return evidence


def analyse(score, guitars, stereo_parts, candidates, predictions, gaps):
    tracks = score['tracks']
    reports = [
        review(tr, x, y, c, g, d)
        for tr, x, y, c, g, d in zip(
            tracks, guitars, stereo_parts, candidates, predictions, gaps, strict=True
        )
    ]
    pairs = {}
    for i, tr in enumerate(tracks):
        for j in range(i + 1, len(tracks)):
            pairs[i, j] = compare_parts(tr['notes'], tracks[j]['notes'])
    return reports, pairs


def report(score, *inputs):
    reports, pairs = analyse(score, *inputs)
    labels = {
        'partial': 'возможный обертон',
        'revoice': 'проверить аппликатуру',
        'tuning': 'проверить строй',
        'voices': 'возможны две партии',
        'unresolved': 'аккорд не помещается',
        'sustain': 'проверить затухание',
    }
    for index, rows in enumerate(reports, 1):
        for r in sorted(rows, key=lambda r: r['start']):
            if r['kind'] not in labels:
                continue
            bar = next(
                (
                    b['number']
                    for b in score['clock']['bars']
                    if b['tick'] <= r['tick'] < b['tick'] + b['ticks']
                ),
                '?',
            )
            status = 'в табах' if r['present'] else 'кандидат'
            print(
                f'Гитара {index}, такт {bar}, {r["start"]:.2f} с, MIDI {r["midi"]} ({status}) — {labels[r["kind"]]}'
            )
    for (i, j), windows in pairs.items():
        print(f'Гитары {i + 1} и {j + 1} — окон с разными рисунками атак {len(windows)}')
