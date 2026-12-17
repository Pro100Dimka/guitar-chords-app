"""Optional stereo role analysis for a single mixed guitar stem."""

import itertools

import numpy as np
from drive_strums import transient_curve
from fretboard import RATE, STANDARD
from notation import written_bars
from playing_position import arrange
from score import validate


def regions(stereo, starts):
    # Distinguish a persistent centre line from a wide guitar dropping out.
    mid, side = [], []
    for t in starts:
        k = max(0, round(t * RATE))
        y = stereo[k : k + 2000]
        mid.append(np.linalg.norm(y[:, 0] + y[:, 1]))
        side.append(np.linalg.norm(y[:, 0] - y[:, 1]))
    mid = np.asarray(mid)
    side = np.asarray(side)
    floor = max(1e-6, 0.18 * np.percentile(mid, 90))
    wide = max(1e-6, np.percentile(side, 90))
    clear = (mid > floor) & (side < 0.55 * mid) & (side < 0.32 * wide)
    heavy = (side > 0.55 * wide) & (side > 0.8 * mid)
    # A mono recording and a global stereo effect provide no role boundary.
    keys = []
    for i in np.flatnonzero(clear):
        if i and clear[i - 1]:
            continue
        if heavy[max(0, i - 6) : i].sum() < 2 or clear[i : i + 6].sum() < 4:
            continue
        stop = i
        while (
            stop < len(clear)
            and not heavy[stop]
            and (clear[stop : stop + 4].any() or side[stop] < 0.4 * wide)
        ):
            if starts[stop] - starts[i] > 5 or mid[stop] < 0.4 * floor:
                break
            stop += 1
        if stop - i >= 4 and heavy[stop : stop + 6].sum() >= 2 and (not keys or keys[-1][1] < i):
            keys.append((i, stop))
    if len(keys) < 2:
        return []
    # A shorter answer can enter while the wide part is still fading.
    # Require a nearby, already isolated phrase and a local drop in side energy.
    extra = []
    for i in range(2, len(starts) - 2):
        if not any(0 < starts[i] - starts[b - 1] < 5 for _, b in keys):
            continue
        if any(a <= i < b for a, b in keys + extra):
            continue
        prev = np.median(side[i - 2 : i])
        if prev < 0.55 * wide or side[i] > 0.58 * prev or mid[i] < floor:
            continue
        stop = i
        while (
            stop < len(starts)
            and side[stop] < 0.78 * prev
            and mid[stop] > floor
            and mid[stop] > side[stop]
        ):
            if any(a <= stop < b for a, b in keys) or starts[stop] - starts[i] > 3:
                break
            stop += 1
        if stop - i >= 3:
            extra.append((i, stop))
    return sorted(keys + extra)


def response_grid(score):
    ticks = []
    times = []
    step = score['clock']['pulseTicks'] // 2
    for bar in score['clock']['bars']:
        for j, (a, b) in enumerate(zip(bar['beats'], bar['beats'][1:])):
            times.extend([a, (a + b) * 0.5])
            ticks.extend([bar['tick'] + 2 * j * step, bar['tick'] + (2 * j + 1) * step])
    return np.array(times), np.array(ticks)


def response_features(st, times):
    notes = np.arange(45, 84)
    hz = 440 * 2 ** ((notes - 69) / 12)
    bins = np.rint(hz[:, None] * np.arange(1, 6) * 8192 / RATE).astype(int)

    def level(t):
        k = round(t * RATE)
        block = st[max(0, k) : max(0, k + 2048)]
        if len(block) < 800:
            return np.zeros_like(bins, float)
        z = np.fft.rfft(block * np.hanning(len(block))[:, None], 8192, axis=0)
        mid = abs(z[:, 0] + z[:, 1])
        side = abs(z[:, 0] - z[:, 1])
        centered = mid * mid / (mid + side + 1e-6)
        return np.maximum(0, centered[bins] - 0.45 * (centered[bins - 6] + centered[bins + 6]))

    after = np.array([level(t) for t in times])
    before = np.array([level(t - 0.115) for t in times])
    rise = np.maximum(0, after - before)
    partials = np.sqrt(after * (rise + 0.12 * after))
    energy = (
        partials[:, :, 0] ** 0.6 * (0.12 * partials[:, :, 0] + partials[:, :, 1:].sum(2)) ** 0.4
    )
    return energy


def phrase_scores(st, times, gaps, predictions):
    energy = response_features(st, times)
    prior = np.zeros_like(energy)
    for t, m, *_ in predictions:
        if not 45 <= m < 84 or t < times[0] - 0.075 or t > times[-1] + 0.075:
            continue
        i = int(np.argmin(abs(times - t)))
        if abs(times[i] - t) < 0.07:
            prior[i, int(m) - 45] = 1
    attack = np.array(
        [
            gaps[max(0, round(t * 100) - 5) : max(0, round(t * 100) + 6), 24:63].max(
                axis=0, initial=0
            )
            for t in times
        ]
    )
    tone = np.sqrt(energy / (energy.max(axis=1, keepdims=True) + 1e-7))
    # Weaken upper partials unsupported by a separate onset.
    tone[:, 12:] *= 1 - 0.6 * tone[:, :-12] * (1 - attack[:, 12:])
    return tone * (0.45 + 0.55 * prior) + 0.42 * attack, prior, attack


def best_line(scores, att):
    notes = np.arange(45, 84)
    delta = abs(notes[:, None] - notes)
    cost = 0.012 * delta + 0.065 * np.maximum(0, delta - 8)
    state = np.zeros(len(notes))
    paths = []
    for row, attack in zip(scores, att):
        v = state[:, None] - cost - 0.5 * (1 - attack) * (delta == 0)
        paths.append(v.argmax(0))
        state = v.max(0) + row
    best = state.argmax()
    result = []
    for row in reversed(paths):
        result.append(int(notes[best]))
        best = row[best]
    return result[::-1]


def detect_windows(st, times):
    anchors = regions(st, times)
    full = [(a, b) for a, b in anchors if b - a >= 4]
    if len(full) < 2:
        return []
    windows = list(anchors)
    # Extend a recurring exchange only with independent stereo evidence.
    for (a, b), (c, d) in itertools.pairwise(full):
        period = c - a
        if period <= max(b - a, d - c) or abs((b - a) - (d - c)) > 2:
            continue
        for u in range(c + period, len(times), period):
            v = min(len(times), u + d - c)
            if v - u < 4:
                break
            if any(i < v and j > u for i, j in full):
                break
            levels = []
            for t in times[u - 2 : v]:
                k = round(t * RATE)
                block = st[max(0, k) : max(0, k + 2000)]
                levels.append(
                    [
                        np.linalg.norm(block[:, 0] + block[:, 1]),
                        np.linalg.norm(block[:, 0] - block[:, 1]),
                    ]
                )
            mid, side = np.array(levels).T
            if (
                side[:2].mean() < 1e-5
                or side[2:5].mean() > 0.78 * side[:2].mean()
                or np.sum(mid[2:] > side[2:]) < 3
            ):
                break
            windows = [(i, j) for i, j in windows if j <= u or i >= v]
            windows.append((u, v))
    return sorted(windows)


def restore_bass(notes, melody, stereo, predictions, setup, step):
    # In a wide rhythm part the prominent treble can hide the power chord.
    # Require a repeated low root and evidence for its fifth within this grip.
    tuning = setup['tuning']
    capo = setup['capo']
    groups = [list(g) for _, g in itertools.groupby(notes, key=lambda n: n['tick'])]
    lead = {n['tick']: n['midi'] for n in melody}
    first, last = min(lead), max(lead)
    by_pitch = {}
    for at, m, *_ in predictions:
        by_pitch.setdefault(int(m), []).append(at)

    def vote(t, m):
        return any(abs(t - at) < 0.065 for at in by_pitch.get(m, ()))

    output = []
    for i, g in enumerate(groups):
        output.extend(g)
        n = g[0]
        tick = n['tick']
        grip = n.get('rhythmGrip')
        if (
            not grip
            or not first <= tick <= last
            or not any(abs(tick - k) <= step * 2 for k in lead)
        ):
            continue
        frets = [(6 - j, f, tuning[j] + capo + f) for j, f in enumerate(grip) if f >= 0]
        root, fifth = frets[:2]
        if fifth[2] - root[2] != 7:
            continue
        t = n['start']
        nearby = [
            row
            for row in groups[max(i - 4, 0) : i + 5]
            if row[0].get('rhythmGrip') == grip and abs(row[0]['start'] - t) < 0.65
        ]
        if not vote(t, root[2]) or sum(vote(row[0]['start'], root[2]) for row in nearby) < 2:
            continue

        # Inspect stereo channels independently to avoid phase cancellation.
        def presence(t, m):
            k = round(t * RATE)
            y = stereo[max(0, k) : max(0, k + 2560)]
            if len(y) < 1500:
                return False
            z = np.linalg.norm(np.fft.rfft(y * np.hanning(len(y))[:, None], 8192, axis=0), axis=1)
            j = round(440 * 2 ** ((m - 69) / 12) * 8192 / RATE)
            return z[j] > 0.1 * z.max() and z[j] > 0.6 * (z[j - 5] + z[j + 5])

        if not any(presence(row[0]['start'], root[2]) for row in nearby):
            continue
        # A stream of model votes on a decaying low chord is not a re-pick.
        # Allow the bass and treble of a rolled stroke to arrive separately.
        bins = [round(440 * 2 ** ((m - 69) / 12) * 8192 / RATE) for _, _, m in (root, fifth)]

        def levels(start, indices=bins):
            k = round(start * RATE)
            block = stereo[max(0, k) : max(0, k + 1920)]
            if len(block) < 1200:
                return np.zeros(len(indices))
            return np.linalg.norm(
                np.fft.rfft(block * np.hanning(len(block))[:, None], 8192, axis=0)[indices], axis=1
            )

        before = levels(t - 0.12)
        after = np.maximum(levels(t), levels(t + 0.06))
        if not np.any(after > 1.4 * before):
            continue
        for string, fret, m in (root, fifth):
            if any(o['string'] == string for o in g) or lead.get(tick) == m:
                continue
            if not (vote(t, m) or presence(t, m)):
                continue
            # When the root is already written, its attack alone cannot
            # justify a fifth whose upper partials are all fading.
            if m == fifth[2] and any(o['midi'] == root[2] for o in g):
                upper = np.rint(440 * 2 ** ((m - 69) / 12) * np.arange(2, 5) * 8192 / RATE).astype(
                    int
                )
                if not np.any(levels(t, upper) > levels(t - 0.12, upper)):
                    continue
            for o in g:
                o['kind'] = 'simultaneous'
            output.append(dict(n, string=string, fret=fret, midi=m, kind='simultaneous'))
    return output


def separate_roles(score, stereo, predictions, gaps, *, companions=None, wide=None):
    """Track a centred response independently of already accepted strums."""
    if len(score['tracks']) != 1 or stereo is None or not score['clock']:
        return []
    rhythm = score['tracks'][0]
    times, ticks = response_grid(score)
    if len(times) < 8:
        return []
    spans = detect_windows(stereo, times)
    if not spans:
        return []
    bars = score['clock']['bars']
    arranged = {n['tick'] for n in rhythm['notes'] if n.get('arranged')}
    step = score['clock']['pulseTicks'] // 2
    frames = []
    for a, b in spans:
        if times[a] < 0 or times[b - 1] >= score['duration'] or np.max(np.diff(times[a:b])) > 0.65:
            continue
        if sum(int(k) in arranged for k in ticks[a:b]) < 0.4 * (b - a):
            continue
        score_matrix, prior, attack = phrase_scores(stereo, times[a:b], gaps, predictions)
        frames.append((a, b, score_matrix, prior, attack))
    if len(frames) < 2:
        return []
    alternatives = {}
    if companions is not None:
        from stem_support import recover

        alternatives = recover(frames, stereo, times, companions(len(stereo)))
    broad = wide(len(stereo)) if wide is not None else None
    power = []
    for t in times:
        k = max(0, round(t * RATE))
        block = stereo[k : k + 2000]
        power.append(np.linalg.norm(block[:, 0] - block[:, 1]))
    typical = np.percentile(power, 90)
    side_flux = transient_curve(stereo[:, 0] - stereo[:, 1])
    peaks = []
    for t in times:
        k = round(t * 200) - 3
        peaks.append(side_flux[max(0, k - 8) : max(0, k + 9)].max(initial=0))
    typical_peak = max(1e-5, np.percentile(peaks, 75))
    existing = {(n['tick'], n['midi']) for n in rhythm['notes']}
    melody = []
    accepted = 0
    removed = set()
    for a, b, matrix, prior, attack in frames:
        peers = [v for c, d, v, _, _ in frames if d - c == b - a and abs(c - a) <= 8 * (b - a)]
        support = np.mean(peers, axis=0)
        # A repeated phrase cannot supply a pitch absent from this occurrence.
        combined = 0.45 * matrix + 0.55 * support
        combined[matrix < 0.12 * matrix.max(axis=1, keepdims=True)] = -10
        pitches = best_line(combined, attack)
        if broad is not None:
            broader, _, _ = phrase_scores(broad, times[a:b], gaps, predictions)
            second = best_line(broader, attack)
        notes = []
        exclude = set()
        for j, m in enumerate(pitches):
            i = a + j
            t = times[i]
            tick = int(ticks[i])
            # The evidence for a new pluck and the choice of fundamental
            # are distinct. Do not lose a pluck when the pitch is ambiguous.
            supported = matrix[j].max() >= 0.35 and (prior[j].any() or attack[j].max() > 0.2)
            k = round(t * RATE)
            block = stereo[k : k + 2000]
            mid = np.linalg.norm(block[:, 0] + block[:, 1])
            side = np.linalg.norm(block[:, 0] - block[:, 1])
            if mid < 1.0e-4:
                continue
            # Keep a simultaneous rhythm stroke if the wide layer is active.
            prev = stereo[max(0, k - 2000) : k]
            lift = side / (np.linalg.norm(prev[:, 0] - prev[:, 1]) + 1e-6)
            # Retain the wide voice during a burst of strumming, even
            # if a single attack is muted between two strong neighbours.
            burst = (
                max(peaks[max(0, i - 2) : i + 1]) > typical_peak
                and max(peaks[i : i + 3]) > typical_peak
            )
            overlapping = side > 0.35 * typical and (
                burst or (lift > 1.25 and peaks[i] > 0.6 * typical_peak)
            )
            if not overlapping and (side < 0.75 * typical or peaks[i] < 0.5 * typical_peak):
                if supported:
                    exclude.add(tick)
                    # Preserve a separate transient between grid points.
                    if i + 1 < len(times):
                        half = round((t + times[i + 1]) * 100) - 3
                        if (
                            side_flux[max(0, half - 6) : max(0, half + 7)].max(initial=0)
                            < typical_peak
                        ):
                            exclude.add(tick + step // 2)
            elif (tick, m) in existing:
                continue
            if not supported:
                continue
            alternative = alternatives.get(i)
            if alternative is not None and not overlapping and (tick, alternative) not in existing:
                m = alternative
            elif broad is not None and alternative is None:
                # A competing pitch must have its own onset in the isolated
                # guitar. Do not duplicate a pitch kept in the rhythm part.
                alt = second[j]
                col = alt - 45
                if (
                    prior[j, col]
                    and matrix[j, col] > 0.12 * matrix[j].max()
                    and broader[j, col] > broader[j, m - 45]
                    and (tick in exclude or (tick, alt) not in existing)
                ):
                    m = alt
            if tick not in arranged and (tick, m) in existing:
                continue
            string, fret = min(
                ((6 - j, m - v) for j, v in enumerate(STANDARD) if 0 <= m - v <= 24),
                key=lambda v: v[1],
            )
            end = min(
                score['duration'], times[i + 1] if i + 1 < len(times) else bars[-1]['beats'][-1]
            )
            notes.append(
                {
                    'tick': tick,
                    'ticks': step,
                    'start': float(t),
                    'end': float(end),
                    'physicalSeconds': float(end - t),
                    'midi': m,
                    'kind': 'single',
                    'techniques': [],
                    'string': string,
                    'fret': fret,
                    'strength': 0.75,
                }
            )
        if len(notes) < 3 or len({n['midi'] for n in notes}) < 2:
            continue
        melody.extend(notes)
        removed.update(exclude)
        accepted += 1
    if accepted < 2:
        return []
    remaining = [n for n in rhythm['notes'] if not (n.get('arranged') and n['tick'] in removed)]
    if not remaining:
        return []
    lead = {
        'setup': {'tuning': list(STANDARD), 'capo': 0},
        'notes': melody,
        'alternatives': [],
        'candidates': [],
    }
    arrange(lead, [b['tick'] for b in bars])
    rhythm['notes'] = restore_bass(remaining, melody, stereo, predictions, rhythm['setup'], step)
    for track in (lead, rhythm):
        track['bars'] = written_bars(track['notes'], bars)
    score['tracks'].append(lead)
    validate(score)
    return [n['tick'] for n in melody]
