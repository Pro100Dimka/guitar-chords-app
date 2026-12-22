"""Optional rhythm guitar arrangement from separated audio, independent of reference tabs."""

import copy
from collections import Counter
from itertools import groupby, pairwise

import numpy as np
from fretboard import RATE, STANDARD
from notation import written_bars
from score import validate

NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']


def shapes():
    # E and A family barre chords, plus common open voicings.
    result = {}
    for f in range(12):
        for minor in (False, True):
            result[(4 + f) % 12, minor] = (f, f + 2, f + 2, f + 1 - minor, f, f)
    for f in range(7):
        for minor in (False, True):
            result[(9 + f) % 12, minor] = (-1, f, f + 2, f + 2, f + 2 - minor, f)
    result.update(
        {
            (0, False): (-1, 3, 2, 0, 1, 0),
            (7, False): (3, 2, 0, 0, 0, 3),
            (2, False): (-1, 0, 0, 2, 3, 2),
            (2, True): (-1, 0, 0, 2, 3, 1),
        }
    )
    return result


def chroma(x, t, low, high):
    start = max(0, round(t * RATE))
    block = x[start : start + 3520]
    if len(block) < 800:
        return np.zeros(12)
    spectrum = abs(np.fft.rfft(block * np.hanning(len(block)), 16384))
    notes = np.arange(low, high)
    freq = 440 * 2 ** ((notes - 69) / 12)
    mag = np.interp(freq * 16384 / RATE, np.arange(len(spectrum)), spectrum)
    v = np.bincount(notes % 12, weights=mag, minlength=12)
    return v / (v.max() + 1e-8)


def local_thirds(upper, guitar, thirds, chosen):
    """A sustained root can change mode. Require agreement in both spectra."""
    selectors = thirds[chosen]
    u = np.take_along_axis(upper, selectors, axis=1)
    g = np.take_along_axis(guitar, selectors, axis=1)
    clear = (
        (np.abs(u[:, 0] - u[:, 1]) > 0.32)
        & (np.abs(g[:, 0] - g[:, 1]) > 0.22)
        & (u.argmax(1) == g.argmax(1))
    )
    votes = np.where(clear, u.argmax(1), -1)
    supported = np.zeros(len(votes), bool)
    same = (votes[1:] == votes[:-1]) & (np.diff(chosen) == 0)
    supported[1:] |= same
    supported[:-1] |= same
    confirmed = np.where(supported, votes, -1)
    # Keep the phrase decision unless both thirds occur in the same root run.
    start = 0
    for _, group in groupby(chosen):
        end = start + sum(1 for _ in group)
        if not {0, 1}.issubset(confirmed[start:end]):
            confirmed[start:end] = -1
        start = end
    return confirmed


def decode_harmony(times, guitar, bass, ensemble):
    g = np.array([chroma(guitar, t, 39, 76) for t in times])
    b = np.array([chroma(bass, t, 27, 50) for t in times])
    # Upper major thirds can be a fifth harmonic or a separate lead line.
    # Check the lower guitar register before overriding repeated voicings.
    lower = np.array([chroma(guitar, t, 39, 63) for t in times])
    roots = np.arange(12)
    # Prefer thirds supported by the overall tonal context when distortion masks them.
    scale = (roots[:, None] + [0, 2, 4, 5, 7, 9, 11]) % 12
    upper = np.array([chroma(ensemble, t, 52, 82) for t in times])
    upper = np.maximum(0, upper - 0.5 * (np.roll(upper, 1, 1) + np.roll(upper, -1, 1)))
    hist = upper.sum(0)
    key = scale[hist[scale].sum(1).argmax()]
    quality = np.array([3, 4])
    thirds = (roots[:, None] + quality) % 12
    q = upper[:, thirds] + 0.25 * g[:, thirds] + 0.45 * np.isin(thirds, key)
    scores = 1.45 * b + g + 0.85 * g[:, (roots + 7) % 12] + 0.35 * q.max(2)
    state = np.zeros(12)
    history = []
    for row in scores:
        paths = state[:, None] - (2.4 if len(history) % 2 else 1.35) * (roots[:, None] != roots)
        history.append(paths.argmax(0))
        state = row + paths.max(0)
    chosen = []
    i = state.argmax()
    for h in reversed(history):
        chosen.append(int(i))
        i = h[i]
    chosen.reverse()
    modes = local_thirds(upper, g, thirds, chosen)
    out = []
    a = 0
    while a < len(chosen):
        r = chosen[a]
        end = a + 1
        while end < len(chosen) and chosen[end] == r and modes[end] == modes[a]:
            end += 1
        third = upper[a:end, thirds[r]].mean(0)
        same = np.array(chosen) == r
        votes = 0.5 * q[a:end, r].mean(0) + 0.5 * q[same, r].mean(0)
        consensus = q[same, r].mean(0)
        low = lower[a:end, thirds[r]].mean(0)
        conflict = bool(
            abs(low[0] - low[1]) < 0.25 * abs(third[0] - third[1])
            and abs(votes[0] - votes[1]) < abs(consensus[0] - consensus[1])
            and votes.argmax() != consensus.argmax()
            and same.sum() >= 3 * (end - a)
        )
        if conflict:
            votes = consensus
        if modes[a] >= 0:
            votes = third
        minor = bool(votes.argmax() == 0)
        for k in range(a, end):
            out.append(
                (
                    r,
                    minor,
                    conflict or abs(third[0] - third[1]) < 0.13 or third.argmax() != votes.argmax(),
                )
            )
        a = end
    return out


def spectral_flux(x):
    # Pool closely spaced strings into one stroke. Include a sixteenth only
    # if there is an attack near it. Do not fill the entire grid.
    if len(x) < 1100:
        return np.zeros(1)
    w = np.lib.stride_tricks.sliding_window_view(x, 768)[::160]
    z = np.log1p(10 * abs(np.fft.rfft(w * np.hanning(768)))[:, 4:190])
    flux = np.maximum(0, z[2:] - np.maximum(z[:-2], z[1:-1])).sum(1)
    return flux


def hits(x, times, notes, *, flux=None):
    if flux is None:
        flux = spectral_flux(x)
    events = np.array([n['start'] for n in notes])
    result = []
    for i, t in enumerate(times):
        k = round(t * 100) - 4
        region = flux[max(0, k - 5) : max(0, k + 6)]
        if not len(region):
            continue
        peak = int(np.argmax(region))
        local = flux[max(0, k - 45) : k + 46]
        strong = region[peak] > np.percentile(local, 87)
        nearby = np.any(abs(events - t) < 0.067)
        if (nearby or (i % 2 == 0 and strong)) and (1 <= peak <= 9 or nearby):
            result.append((i, float(region[peak]) * (1 + 0.5 * nearby) * (1 + 0.25 * (i % 2 == 0))))
    weight = dict(result)
    return [
        i
        for i, s in result
        if not any(
            j in weight and abs(times[j] - times[i]) < 0.17 and s < 0.5 * weight[j]
            for j in (i - 1, i + 1)
        )
    ]


def recurring(strikes, owners, harmony, active):
    """Vote on the rhythm of nearby bars with the same harmonic outline."""
    starts = np.flatnonzero(np.r_[True, np.diff(owners) != 0, len(owners) > 0])
    found = set(strikes)
    rows = []
    for a, b in pairwise(starts):
        sequence = tuple(root for root, _ in groupby(harmony[k][0] for k in range(a // 2, b // 2)))
        rows.append((sequence, np.array([k in found for k in range(a, b)])))
    out = []
    for i, (sequence, mask) in enumerate(rows):
        if not active[i]:
            continue
        similar = [
            other
            for j, (key, other) in enumerate(rows)
            if active[j]
            and abs(j - i) <= 8
            and len(mask) == len(other)
            and key == sequence
            and np.count_nonzero(mask & other) >= 0.4 * min(mask.sum(), other.sum())
        ]
        if len(similar) >= 3:
            rate = np.mean(similar, axis=0)
            # Merge flams into the nearby recurrent stroke, preserving
            # isolated attacks and never adding a beat to a silent gap.
            nearby = np.r_[False, mask[:-1]] | np.r_[mask[1:], False]
            strong = (rate >= 0.7) & (nearby | mask)
            adjacent = np.r_[False, strong[:-1]] | np.r_[strong[1:], False]
            mask = strong | (mask & ((rate >= 0.4) | ~adjacent))
        out.extend(starts[i] + np.flatnonzero(mask))
    return out


def accents(flux, times):
    """Compare each attack to local fluctuations, preserving dynamic changes."""
    result = []
    for t in times:
        k = round(100 * t) - 4
        local = flux[max(0, k - 50) : k + 51]
        peak = flux[max(0, k - 6) : k + 4]
        if not len(local):
            result.append(0)
            continue
        floor, top = np.percentile(local, [50, 94])
        result.append(np.clip((peak.max(initial=0) - floor) / (top - floor + 1.0e-6), 0, 1.6))
    return np.array(result)


def phrase_hits(strikes, times, owners, active, flux, guitars, drums):
    """Share a rhythmic prior between bars with similar drum and guitar accents."""
    picked = accents(flux, times)
    combined = (
        accents(spectral_flux(np.sum(guitars, axis=0)), times) if len(guitars) > 1 else picked
    )
    drum = accents(spectral_flux(drums), times)
    borders = np.flatnonzero(np.r_[True, np.diff(owners) != 0, True])
    prior = np.zeros(len(times))
    prior[strikes] = 1
    evidence = 0.38 * picked + 0.32 * combined + 0.30 * prior
    out = []
    for i, (a, b) in enumerate(pairwise(borders)):
        if not active[i]:
            continue
        peers = []
        for j, (c, d) in enumerate(pairwise(borders)):
            if not active[j] or i == j or b - a != d - c:
                continue
            dist = np.mean(abs(drum[a:b] - drum[c:d])) + 0.45 * np.mean(
                abs(evidence[a:b] - evidence[c:d])
            )
            peers.append((dist, c, d))
        nearby = [evidence[c:d] for dist, c, d in sorted(peers)[:10] if dist < 0.55]
        if len(nearby) < 3:
            out.extend(a + np.flatnonzero(prior[a:b]))
            continue
        support = np.mean(nearby, axis=0)
        score = 0.40 * evidence[a:b] + 0.60 * support
        mask = (score >= 0.64) & (evidence[a:b] > 0.22)
        mask |= evidence[a:b] > 1.0
        # A solo from a different part cannot create a new strum.
        mask &= (prior[a:b] > 0) | (picked[a:b] > 0.3)
        # When two adjacent slots compete for one accent, retain a softer
        # one only with independent activity in the selected part.
        for k in np.flatnonzero(mask):
            if picked[a + k] < 0.45 and any(
                0 <= j < len(mask) and score[j] > score[k] + 0.15 for j in (k - 1, k + 1)
            ):
                mask[k] = False
        out.extend(a + np.flatnonzero(mask) if mask.sum() >= 3 else a + np.flatnonzero(prior[a:b]))
    return out


def repeated_changes(harmony, owners, active):
    """Recover poorly resolved changes from bars with a shared first chord."""
    result = list(harmony)
    starts = np.flatnonzero(np.r_[True, np.diff(owners) != 0, True]) // 2
    bars = [harmony[a:b] for a, b in pairwise(starts)]
    for j, bar in enumerate(bars):
        if not active[j] or not bar:
            continue
        peers = [
            other
            for i, other in enumerate(bars)
            if i != j and active[i] and len(other) == len(bar) and other[0][0] == bar[0][0]
        ]
        if len(peers) < 4:
            continue
        for k, (root, minor, weak) in enumerate(bar):
            (r, m), n = Counter(row[k][:2] for row in peers).most_common(1)[0]
            if n / len(peers) < 0.72:
                continue
            if (root == r and weak) or (r in [h[0] for h in bar] and weak):
                result[starts[j] + k] = (r, m, weak)
    return result


def anticipate(harmony, strikes, times, x, owners):
    """Allow a strum to anticipate a chord, checking for newly sounding notes."""
    labels = {int(i): harmony[i // 2] for i in strikes}

    def tones(h):
        r, m, _ = h
        return {r, (r + 7) % 12, (r + 3 if m else r + 4) % 12}

    for k in range(1, len(harmony)):
        old, new = harmony[k - 1], harmony[k]
        if old[0] == new[0]:
            continue
        new_only = sorted(tones(new) - tones(old))
        old_only = sorted(tones(old) - tones(new))
        if not new_only or not old_only:
            continue
        for i in range(2 * k - 1, max(-1, 2 * k - 4), -1):
            if owners[i] != owners[2 * k]:
                break
            if i not in labels:
                continue
            if labels[i][:2] != old[:2]:
                break
            t = times[i]
            dt = times[2 * k] - t
            if dt > 0.36:
                break
            v = chroma(x, t, 39, 76)
            before = chroma(x, t - 0.2, 39, 76)
            fresh = (v - before)[new_only].max()
            if fresh < 0.18 or v[new_only].max() < 0.35:
                break
            if v[old_only].max() > 0.85 and fresh < 0.55:
                break
            labels[i] = new
    return labels


def activity(bars, drums, bass, guitar):
    """Separate ensemble-backed measures from guitar-led measures."""
    def audible(stem):
        rms = []
        for bar in bars:
            start = max(0, round(bar['beats'][0] * RATE))
            stop = max(0, round(bar['beats'][-1] * RATE))
            block = stem[start:stop]
            rms.append(np.std(block) if len(block) else 0.0)
        rms = np.array(rms)
        return rms > max(0.00001, 0.3 * np.percentile(rms, 90))

    backing = audible(drums) & audible(bass)
    playing = audible(guitar)
    return playing & backing, playing & ~backing


def arrange_rhythm(score, index, guitars, bass, drums, *, drive=None, phrase_voicing=False,
                   guitar_led=None):
    """Make an explicit accompaniment edition, not a literal transcription."""
    result = copy.deepcopy(score)
    tr = result['tracks'][index]
    setup = tr['setup']
    if not result['clock'] or bass is None or drums is None:
        raise ValueError('Rhythm arrangement requires a beat grid, drums and bass')
    offsets = {a - b for a, b in zip(setup['tuning'], STANDARD, strict=True)}
    if len(offsets) != 1 or (drive is None and (offsets != {0} or setup['capo'])):
        raise ValueError('This arrangement requires standard tuning without capo')
    transpose = offsets.pop() + setup['capo']
    bars = result['clock']['bars']
    stride = result['clock']['pulseTicks']
    ticks = []
    times = []
    owners = []
    for j, bar in enumerate(bars):
        for h, (a, b) in enumerate(zip(bar['beats'], bar['beats'][1:])):
            for k in range(4):
                ticks.append(bar['tick'] + stride * h + stride * k // 4)
                times.append(a + (b - a) * k / 4)
                owners.append(j)
    x = guitars[index]
    harmony = decode_harmony(times[::2], x, bass, np.sum(guitars, axis=0))
    active, independent = activity(bars, drums, bass, x)
    if guitar_led is not None:
        guitar_led.extend(np.flatnonzero(independent))
    if drive is not None:
        from drive_strums import (
            drive_hits,
            repeated_fifths,
            sounding_strings,
            transient_curve,
        )

        strikes, active = drive_hits(x, times, owners, active, *drive)
        fifths = repeated_fifths(times, drive[0])
        selected = set(strikes)
        flux = transient_curve(x)
        for slot, (low, tight) in fifths.items():
            if not tight or not active[owners[slot]] or slot in selected:
                continue
            if not {slot - 1, slot + 1} <= selected or low % 12 != harmony[slot // 2][0]:
                continue
            if any(fifths.get(j, (None,))[0] != low for j in (slot - 1, slot + 1)):
                continue
            if owners[slot - 1] != owners[slot + 1] or not 0 <= times[slot] < result['duration']:
                continue
            k = round(times[slot] * 200) - 3
            # Require a distinct local maximum, not the tail of either neighbour.
            if (
                k >= 12
                and k + 12 < len(flux)
                and flux[k - 6 : k + 7].max()
                > max(flux[k - 12 : k - 6].max(), flux[k + 7 : k + 13].max())
            ):
                strikes.append(slot)
        strikes.sort()
        predictions = sorted(drive[0], key=lambda row: row[0])
        starts_gtp = np.array([row[0] for row in predictions])
    else:
        flux = spectral_flux(x)
        strikes = hits(x, times, tr['notes'], flux=flux)
        counts = np.bincount([owners[i] for i in strikes], minlength=len(bars))
        active &= counts >= 4
        strikes = recurring(strikes, owners, harmony, active)
        strikes = phrase_hits(strikes, times, owners, active, flux, guitars, drums)
    old = tr['notes']
    starts = [bar['tick'] for bar in bars]
    notes = [n for n in old if not active[np.searchsorted(starts, n['tick'], side='right') - 1]]
    harmony = repeated_changes(harmony, owners, active)
    reviewed = {}
    if drive is not None and phrase_voicing:
        from drive_strums import evidence
        from stroke_voicing import phrase_shapes, pitch_votes, review_pulse

        votes = pitch_votes(times, drive[0])
        strength, _ = evidence(x, times, drive[0])
        confidence = [
            drive[1][max(0, round(t * 100) - 4):max(0, round(t * 100) + 5), :2].max(initial=0)
            for t in times
        ]
        strikes = review_pulse(strikes, owners, votes, strength, confidence)
    labels = anticipate(harmony, strikes, times, x, owners)
    grips = shapes()
    if drive is not None and phrase_voicing:
        reviewed = phrase_shapes(strikes, times, labels, grips, transpose, votes, STANDARD)
    log = []
    for i in strikes:
        i = int(i)
        root, minor, weak = labels[i]
        t = times[i]
        log.append((owners[i] + 1, round(t, 3), NAMES[root] + ('m' if minor else ''), weak))
        shape = grips[(root - transpose) % 12, minor]
        if drive is not None:
            lo, hi = np.searchsorted(starts_gtp, [t - 0.055, t + 0.055])
            low = next(STANDARD[j] + transpose + f for j, f in enumerate(shape) if f >= 0)
            if i in reviewed:
                shape = reviewed[i]
            elif (
                i in fifths
                and fifths[i][0] == low
                and low % 12 == root
                and any(fifths.get(j, (None,))[0] == low for j in (i - 1, i + 1))
            ):
                first = next(j for j, f in enumerate(shape) if f >= 0)
                shape = tuple(f if j in (first, first + 1) else -1 for j, f in enumerate(shape))
            else:
                shape = sounding_strings(
                    x, t, shape, setup['tuning'], setup['capo'], predictions[lo:hi], weak
                )
        for s, f in enumerate(shape):
            if f < 0:
                continue
            notes.append(
                {
                    'start': t,
                    'end': min(t + 0.4, result['duration']),
                    'midi': STANDARD[s] + transpose + f,
                    'string': 6 - s,
                    'fret': f,
                    'kind': 'single' if shape.count(-1) == 5 else 'simultaneous',
                    'tick': ticks[i],
                    'ticks': stride,
                    'techniques': [],
                    'strength': 0.75,
                    'arranged': True,
                    **(
                        {'rhythmGrip': grips[(root - transpose) % 12, minor]}
                        if drive is not None
                        else {}
                    ),
                }
            )
    notes.sort(key=lambda n: (n['tick'], n['start']))
    endtick = bars[-1]['tick'] + bars[-1]['ticks']
    endtime = result['duration']
    for n in notes:
        if n.get('arranged'):
            n['ticks'] = min(n['ticks'], endtick - n['tick'])
    for n in reversed(notes):
        if n.get('arranged'):
            endtick = n['tick']
            endtime = n['start']
        elif n['tick'] < endtick:
            n['ticks'] = min(n['ticks'], endtick - n['tick'])
            n['end'] = min(n['end'], endtime)
    groups = [list(g) for _, g in groupby(notes, key=lambda n: n['tick'])]
    for j, group in enumerate(groups):
        if group[0].get('arranged') and j + 1 < len(groups):
            after = groups[j + 1][0]
            for n in group:
                n['ticks'] = min(n['ticks'], after['tick'] - n['tick'])
                n['end'] = min(n['end'], after['start'])
        for n in group:
            n['physicalSeconds'] = n['end'] - n['start']
    tr['notes'] = notes
    tr['bars'] = written_bars(notes, bars)
    validate(result)
    return result, log
