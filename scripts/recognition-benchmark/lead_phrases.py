"""Follow a rising guitar voice across the changing grips of its accompaniment."""

from collections import defaultdict

import numpy as np
from melody_evidence import fits_grid
from metrical_score import attack_beats
from playable_preview import Attack
from scipy.ndimage import maximum_filter1d


def _segment_path(emission, transition, durations, rng=None):
    """Explicit-duration forward filtering/backward sampling or Viterbi."""
    total, states = emission.shape
    width = durations.shape[1]
    sums = np.vstack([np.zeros(states), emission.cumsum(axis=0)])
    prefix = np.zeros_like(sums)
    tail = np.zeros_like(sums)
    reduce = np.max if rng is None else np.logaddexp.reduce
    for stop in range(1, total + 1):
        start = max(0, stop - width)
        segments = prefix[start:stop] - sums[start:stop]
        segments += durations[stop - 1, :stop - start][::-1, None]
        tail[stop] = sums[stop] + reduce(segments, axis=0)
        prefix[stop] = reduce(tail[stop, :, None] + transition, axis=0)

    def choose(logits):
        if rng is None:
            return int(logits.argmax())
        weights = np.exp(logits - logits.max()).cumsum()
        return int(weights.searchsorted(rng.random() * weights[-1]))

    path = np.empty(total, dtype=int)
    stop = total
    state = choose(tail[total])
    while stop:
        start = max(0, stop - width)
        weights = prefix[start:stop, state] - sums[start:stop, state]
        weights += durations[stop - 1, :stop - start][::-1]
        begin = start + choose(weights)
        path[begin:stop] = state
        if begin:
            state = choose(tail[begin] + transition[:, state])
        stop = begin
    return path


def _meter_prior(onsets, phase, width):
    """Estimate a metrical transition matrix from measured attack spacings."""
    from scipy.signal import find_peaks

    peaks = find_peaks(onsets, height=np.percentile(onsets, 60))[0]
    lengths = np.arange(1, width + 1)
    counts = np.ones((width, width))
    counts[:, width % lengths == 0] += 1
    gaps = np.diff(peaks)
    keep = gaps <= width
    np.add.at(counts, (phase[peaks[:-1][keep]], gaps[keep] - 1), 1)
    counts /= counts.sum(1, keepdims=True)
    start = np.arange(len(phase))[:, None] + 1 - lengths
    return np.log(counts[phase[start.clip(min=0)], lengths - 1])


def _pitch_spectrum(wave, centers):
    """Pool STFT energy into logarithmic bands, preserving stereo power."""
    from scipy.fft import rfft

    bins = np.arange(24, 111)
    freq = 440 * 2 ** ((bins - 69) / 12)
    index = np.rint(freq * 8192 / 16000).astype(int)
    if wave.ndim == 1:
        wave = wave[:, None]
    padded = np.pad(wave, ((2048, 2048), (0, 0)))
    windows = np.lib.stride_tricks.sliding_window_view(padded, 4096, axis=0)
    taper = np.hanning(4096).astype('f')
    result = np.empty((len(centers), len(bins)))
    for j in range(0, len(centers), 64):
        block = windows[centers[j:j+64].clip(0, len(windows)-1)]
        z = abs(rfft(block * taper, 8192, axis=-1))
        mag = maximum_filter1d(z, 5, axis=-1)[:, :, index]
        result[j:j+len(block)] = np.linalg.norm(mag, axis=1)
    return result


def _harmonics(keys):
    bins = np.arange(24, 111)
    h = np.arange(1, 9)
    partials = keys[:, None] + 12 * np.log2(h)
    distance = bins - partials[:, :, None]
    bank = (np.exp(-.5 * (distance / .46) ** 2) / h[None, :, None]).sum(1)
    return bank / bank.sum(1, keepdims=True)


def _transition_path(prior, distance):
    # Smooth the recording's transitions with a proximity prior.
    counts = np.exp(-distance / 4)
    idx = prior.argmax(1)
    changes = np.flatnonzero(np.diff(idx))
    np.add.at(counts, (idx[changes], idx[changes+1]), 1)
    return np.log(counts / counts.sum(1, keepdims=True))


def _strum_dictionary(strength, phase, width):
    """Match each bar to repeated patterns without manufacturing onsets."""
    from scipy.spatial.distance import cdist

    start = int(phase[0])
    data = np.pad(strength, (start, (-(start + len(strength))) % width))
    bars = data.reshape(-1, width)
    observed = bars > np.maximum(.1, .35 * bars.max(1, keepdims=True))
    patterns, counts = np.unique(observed, axis=0, return_counts=True)
    if len(patterns) < 2:
        return observed.ravel()[start:start+len(strength)]
    cost = cdist(observed, patterns, metric='hamming') * width
    match = (cost - np.log1p(counts)).argmin(1)
    return patterns[match].ravel()[start:start+len(strength)]


def octave_evidence(stereo, times, keys):
    """Find independently reinforced even partials at measured guitar attacks.

    A single strong second harmonic is insufficient. Compare upper partials
    with the smooth envelope of the lower note and test for a fresh attack.
    """
    from scipy.fft import rfft

    partial = np.arange(1, 8)
    hz = 440 * 2 ** ((np.asarray(keys) - 69) / 12)
    bins = np.rint(hz[:, None] * partial * 4096 / 16000).astype(int)
    valid = bins < 2046
    bins = bins.clip(2, 2046)
    window = np.hanning(1536).astype("f")
    centers = np.rint(times * 16000).astype(int)
    padded = np.pad(stereo, ((1600, 1600), (0, 0)))
    frames = np.lib.stride_tricks.sliding_window_view(padded, 1536, axis=0)
    result = np.zeros((len(times), len(keys)))
    for start in range(0, len(times), 64):
        pos = centers[start:start+64, None] + np.array([0, 1664])
        z = rfft(frames[pos.clip(0, len(frames)-1)] * window, 4096, axis=-1)
        power = np.linalg.norm(z, axis=2)
        levels = maximum_filter1d(power, 5, axis=-1)[:, :, bins] * valid
        before, after = levels[:, 0], levels[:, 1]
        peak = power[:, 1].max(1, keepdims=True) + 1e-8
        # Both fundamentals must stand out from the adjacent semitones.
        f = after[:, :, 0]
        high = after[:, :, 1]
        low_peak = f >= maximum_filter1d(f, 3, axis=1)
        upper_peak = high >= maximum_filter1d(high, 3, axis=1)
        odd = after[:, :, ::2]
        even = after[:, :, 1::2]
        smooth = np.sqrt(odd[:, :, :-1] * odd[:, :, 1:])
        excess = np.maximum(0, even - smooth)
        supported = (excess > .04 * peak[:, :, None]).sum(2) >= 2
        rising = np.maximum(0, even - before[:, :, 1::2]).sum(2)
        attack = rising > .12 * even.sum(2)
        present = low_peak & upper_peak & (f > .12 * peak) & (high > .12 * peak)
        result[start:start+len(pos)] = (
            present * supported * attack * np.sqrt(f * high) / peak
        )
    return result


def octave_streams(stereo, times, pitches, pulse):
    """Track a repeated pitch pair independently of the backing's movement."""
    from collections import Counter

    from playing_position import placements

    if len(times) < 4 or pulse <= 0:
        return {}
    keys = np.arange(40, 77)
    evidence = octave_evidence(stereo, times, keys)
    result = {}
    for col, key in enumerate(keys):
        p = int(key)
        hits = np.flatnonzero(evidence[:, col])
        if len(hits) < 4:
            continue
        pair = {p, p+12}
        grips = placements((p, p+12), (40, 45, 50, 55, 59, 64), 0)
        if not any(abs(s-u) == 2 and abs(f-g) <= 3 for (s, f), (u, g) in grips):
            continue
        for i in hits:
            nearby = hits[abs(times[hits] - times[i]) <= 4 * pulse]
            if len(nearby) < 4:
                continue
            # An octave that follows the same bass and chord throughout is
            # compatible with a single chord grip. Require a changing bed.
            roots = Counter()
            for j in nearby:
                rest = pitches[j] - pair
                if len(rest) >= 2 and min(rest) < p:
                    roots[min(rest)] += 1
            if len(roots) < 2 or roots.most_common(2)[1][1] < 2:
                continue
            if sum(bool(pair & pitches[j]) for j in nearby) * 2 < len(nearby):
                continue
            weight = evidence[nearby, col].sum()
            if weight > result.get(i, (0, None))[0]:
                result[i] = (weight, p)
    return {int(i): p for i, (_, p) in result.items()}


def _polyphonic_states(obs, grid, pulse, keys, ratio, posterior):
    """Propose two-string states from attacks, before assigning any hands."""
    from collections import defaultdict
    from itertools import combinations

    from playing_position import placements
    from scipy.signal import find_peaks

    attack = obs["onset"][:, keys-21] * maximum_filter1d(
        obs["frame"][:, keys-21], 9, axis=0
    )
    strength = attack.max(1)
    peaks = find_peaks(strength, height=.15, distance=8)[0]
    times = peaks / 100.
    pitches = [set(keys[a >= max(.15, .32 * a.max())]) for a in attack[peaks]]
    pairs = defaultdict(dict)
    streams = octave_streams(obs["stereo"], times, pitches, pulse)
    for i, t in enumerate(times):
        j = int(np.argmin(abs(grid - t)))
        if i in streams:
            p = streams[i]
            pairs[p, p+12][j] = t
        # Other double stops must be independently present on the lead
        # stem with simultaneous accompaniment on the rhythm stem.
        if len(pitches[i]) < 3 or not any(ratio[j, p-36] < .35 for p in pitches[i]):
            continue
        strong = sorted(int(p) for p in pitches[i] if ratio[j, p-36] > .65
                        and posterior[j, p-36] > .5)
        for a, b in combinations(strong, 2):
            if b-a != 12 and placements((a, b), (40, 45, 50, 55, 59, 64), 0):
                pairs[a, b][j] = t
    return {pair: hits for pair, hits in pairs.items() if len(hits) >= 3}


def joint_score(obs, ctx):
    """Factorial HSMM with a shared Poisson spectrum (Shibata et al., 2019).

    Use stem evidence and empirical priors from this recording instead of
    corpus-trained tables. All three chains can rest. The note detector
    supplies likelihoods here, before thresholding or assigning any attacks.
    """
    from scipy.signal import resample_poly
    from tonal_context import CHORDS

    ticks = np.asarray(ctx.ticks)
    if len(ticks) < 3 or np.any(np.diff(ticks) <= 0) or not len(obs["frame"]):
        return None
    duration = len(obs["stereo"]) / 16000
    step = np.median(np.diff(ticks))
    before = np.arange(ticks[0] - step, -step, -step)[::-1]
    after = np.arange(ticks[-1] + step, duration + step, step)
    axis = np.r_[before, ticks, after]
    grid = np.interp(np.arange((len(axis)-1)*4) / 4, np.arange(len(axis)), axis)
    keep = (grid >= 0) & (grid < duration)
    width = 4 * ctx.count
    phase = (np.flatnonzero(keep) - 4 * (ctx.phase + len(before))) % width
    grid = grid[keep]
    if len(grid) < width:
        return None
    center = np.rint((grid + .1 * step) * 16000).astype(int)
    guitar = _pitch_spectrum(obs["stereo"], center)
    if "role_wave" in obs:
        lead = _pitch_spectrum(obs["role_wave"][:, 1], center)
        rhythm = _pitch_spectrum(obs["role_wave"][:, 0], center)
    else:
        lead = rhythm = guitar * .5
    bass = _pitch_spectrum(resample_poly(obs["joint_bass"], 160, 441), center)
    keys = np.arange(36, 89)
    low = np.arange(24, 56)
    pitches = [np.arange(24), keys, low]
    membership = CHORDS[:24, keys % 12].astype(float)
    tones = _harmonics(keys)
    chord_bank = (membership * np.exp(-((keys - 55) / 15)**2)) @ tones
    banks = [chord_bank, tones, _harmonics(low)]
    frames = (center // 160).clip(0, len(obs["frame"])-1)
    posterior = obs["frame"][frames][:, keys - 21]
    attacks = maximum_filter1d(obs["onset"][:, keys - 21], 9, axis=0)
    picked = attacks[(grid * 100).round().astype(int).clip(0, len(attacks)-1)]
    ratio = lead[:, keys-24] / (lead[:, keys-24] + rhythm[:, keys-24] + 1e-8)
    backing = posterior * (1 - ratio)
    chord = backing @ membership.T
    chord /= np.maximum(1., backing.sum(1, keepdims=True))
    ctx_idx = (ctx.times.searchsorted(grid, side="right") - 1).clip(0, len(ctx.times)-1)
    chord += .25 * CHORDS[:24].dot(
        CHORDS[ctx.chords[ctx_idx]].astype(float).T
    ).T / 3
    # A separator can put both guitars into the rhythm stem. A sounding
    # non-chord tone in the upper register can still start a melody.
    outside = 1 - membership[chord.argmax(1)]
    independent = posterior * outside * (keys >= 55)
    independent *= (backing.sum(1, keepdims=True) > 1)
    melody = np.maximum(posterior * ratio, independent * .7)
    test_pairs = obs.get("joint_double_stops", False)
    doubles = _polyphonic_states(obs, grid, step, keys, ratio, posterior) if test_pairs else {}
    if doubles:
        upper = np.array([b for a, b in doubles])
        lower = np.array([a for a, b in doubles])
        pitches[1] = np.r_[keys, upper]
        banks[1] = np.vstack([tones, (tones[lower-36] + tones[upper-36]) / 2])
        support = np.zeros((len(grid), len(doubles)))
        for col, hits in enumerate(doubles.values()):
            support[list(hits), col] = 1
        melody = np.column_stack([melody, support])
    fundamental = bass[:, low - 24]
    bass_score = fundamental + bass @ banks[2].T
    bass_score /= bass_score.max(1, keepdims=True) + 1e-8
    likelihood = [chord, melody, bass_score]
    energy = np.column_stack([s.sum(1) for s in (rhythm, lead, bass)])
    total = energy.sum(1, keepdims=True)
    activity = energy / (energy + .06 * np.percentile(total, 80) + 1e-8)
    activity[:, 1] = np.maximum(activity[:, 1], independent.max(1))
    if doubles:
        activity[:, 1] = np.maximum(activity[:, 1], support.max(1))
    templates, priors, transitions, lengths = [], [], [], []
    strums = (picked * (1-ratio)).sum(1)
    pattern = _strum_dictionary(strums, phase, width)
    novelty = np.maximum(0., np.diff(bass, axis=0, prepend=0)).sum(1)
    for r, strength in enumerate((strums, (picked * ratio).max(1), novelty)):
        basis = banks[r] / banks[r].sum(1, keepdims=True)
        # Silence has no broadband spectrum. A free uniform component here
        # absorbs distorted guitar energy and makes the melody disappear.
        templates.append(np.vstack([basis, np.zeros(basis.shape[1])]) + 1e-5)
        cue = likelihood[r] * activity[:, r:r+1]
        prior = np.column_stack([cue, 1 - activity[:, r]])
        priors.append(prior)
        if r:
            distance = abs(pitches[r][:, None] - pitches[r])
        else:
            distance = 4 * (3 - membership[:, :12] @ membership[:, :12].T)
        distance = np.pad(distance, ((0, 1), (0, 1)), constant_values=4)
        transitions.append(_transition_path(prior, distance))
        lengths.append(_meter_prior(strength, phase, width))

    # Blocked Gibbs: allocate mixture counts, sample conditional segment
    # paths, then update the state spectra and activations with Gamma priors.
    # A local random stream makes repeated runs reproducible on identical audio.
    rng = np.random.default_rng(0)
    mix = guitar + bass
    observed = rng.poisson(np.minimum(100 * mix / (np.percentile(mix.sum(1), 75) + 1e-8), 1000))
    observed = observed.clip(0, 1000).astype(int)
    paths = [x.argmax(1) for x in priors]
    bases = templates.copy()
    levels = (energy + 1e-6) / (total + 3e-6) * observed.sum(1, keepdims=True)
    history = [np.zeros_like(p) for p in priors]
    masks = [np.pad(CHORDS[:24, k % 12].astype(float), ((0, 1), (0, 1)))
             for k in pitches[1:]]
    if doubles:
        masks[0][:-1, len(keys):-1] = (masks[0][:-1, len(keys):-1]
                                       + CHORDS[:24, lower % 12]) / 2
    for sweep in range(5):
        rates = [bases[r][paths[r]] * levels[:, r:r+1] + 1e-9 for r in range(3)]
        first = rng.binomial(observed, rates[0] / sum(rates))
        second = rng.binomial(observed - first, rates[1] / (rates[1] + rates[2]))
        for r, counts in enumerate((first, second, observed-first-second)):
            emission = counts @ np.log(bases[r]).T
            emission -= levels[:, r:r+1] * bases[r].sum(1)
            emission += 8 * priors[r]
            if r == 1 and doubles:
                emission[:, len(keys):-1][support == 0] = -1000
            if r == 0:
                for other in (1, 2):
                    emission += masks[other-1][:, paths[other]].T
            else:
                emission += masks[r-1][paths[0]]
            if sweep == 4:
                emission += np.log1p(history[r])
            path = _segment_path(emission, transitions[r], lengths[r],
                                 None if sweep == 4 else rng)
            paths[r] = path
            if sweep == 4:
                continue
            history[r][np.arange(len(path)), path] += 1
            stats = np.zeros_like(templates[r])
            np.add.at(stats, path, counts)
            mass = np.bincount(path, weights=levels[:, r], minlength=len(stats))
            bases[r] = rng.gamma(stats + 200 * templates[r]) / (200 + mass[:, None])
            bases[r] = np.maximum(bases[r], 1e-10)
            bases[r][-1] = templates[r][-1]
            levels[:, r] = rng.gamma(counts.sum(1) + 1.) / (bases[r][path].sum(1) + .05)
    paired = {}
    for col, (pair, hits) in enumerate(doubles.items()):
        for j, t in hits.items():
            if paths[1][j] == len(keys) + col:
                paired[t] = pair
    return {
        "pairs": paired,
        "double_stops": test_pairs,
        "time": grid, "chord": paths[0], "lead": np.r_[pitches[1], -1][paths[1]],
        "bass": np.r_[low, -1][paths[2]], "pattern": pattern, "ratio": ratio,
        "confidence": history[1][np.arange(len(grid)), paths[1]] / 4,
        "bass_confidence": history[2][np.arange(len(grid)), paths[2]] / 4,
    }


def joint_bass_events(events, raw, score):
    """Resolve disputed bass octaves while keeping the measured pluck times."""
    from bass_score import _lower_partials
    from scipy.signal import resample_poly

    audio = resample_poly(raw, 160, 441)
    out = []
    for event in events:
        t, end, key = event["start"], event["end"], event["midi"]
        a, b = score["time"].searchsorted([t, end])
        if (b - a >= 2 and np.all(score["bass_confidence"][a:b] >= .75)
                and np.all(score["bass"][a:b] == key - 12)
                and _lower_partials(audio, round(100*t), round(100*end), key)):
            event = dict(event, midi=key - 12)
        out.append(event)
    return out


def joint_attacks(obs, score):
    """Promote weak measured onsets before the detector's relative thresholds."""
    from tonal_context import CHORDS

    onset = obs["onset"].copy()
    for i, t in enumerate(score["time"]):
        k = round(t * 100)
        start, stop = max(0, k - 5), min(len(onset), k + 6)
        if stop <= start:
            continue
        p = score["lead"][i]
        if p > 0 and score["confidence"][i] >= .5 and score["ratio"][i, p-36] > .5:
            onset[start:stop, p-21] *= 1.35
        chord = score["chord"][i]
        if chord < 24 and score["pattern"][i]:
            cols = np.flatnonzero(CHORDS[chord, (np.arange(88)+21) % 12])
            onset[start:stop, cols] *= 1.1
    return dict(obs, onset=np.minimum(onset, 1.))


def project_pairs(rows, route, pairs, attack_times, extra):
    """Keep both sounding strings on the same hand, including inner voices."""
    from playing_position import placements

    if not pairs or not rows:
        return {}
    times = np.array([t for t, _, _ in rows])
    tuning = (min(40, min(min(keys) for _, keys, _ in rows)), 45, 50, 55, 59, 64)
    assigned = {}
    for start, pair in sorted(pairs.items()):
        i = int(np.argmin(abs(times-start)))
        t, keys, info = rows[i]
        if abs(start-t) > .055 or t in assigned or any(abs(n[0]-t) < .06 for n in extra):
            continue
        other = sorted(set(keys).difference(pair))
        if not other or not placements(tuple(other), tuning, 0):
            continue
        if not placements(pair, tuning, 0):
            continue
        if any(q not in pair for q in route[i][1]) and not set(keys).intersection(pair):
            continue
        # Only add a pitch for an explicitly observed double stop. The
        # other hand may already include either or both of the strings.
        score = float(np.median([info[q][0] for q in keys]))
        for q in pair:
            info.setdefault(q, (score, 0.))
            attack_times[t][q] = round(start * 100)
        route[i] = (other, list(pair))
        assigned[round(start*100)/100] = pair
    return assigned


def reunite_grips(parts, pulse, protected=()):
    """Return octave doublings to a repeated playable grip, retaining every pitch."""
    from itertools import groupby

    from playing_position import placements

    if not all(parts) or pulse <= 0:
        return parts
    rhythm, solo = parts
    tuning = (min(40, min(n[2] for n in rhythm)), 45, 50, 55, 59, 64)
    guard = {(t, p) for t, _, p, _ in protected}
    rows = [(t, {n[2] for n in g}) for t, g in groupby(sorted(rhythm), key=lambda n: n[0])]
    times = np.array([t for t, _ in rows])
    runs = []
    run = []
    for t, group in groupby(sorted(solo), key=lambda n: n[0]):
        notes = list(group)
        i = int(np.argmin(abs(times-t)))
        start, chord = rows[i]
        line = {n[2] for n in notes}
        keys = tuple(sorted(chord | line))
        if (abs(start-t) > .035 or len(keys) < 3 or chord & line
                or any((t, p) in guard for p in line)
                or any(p-12 not in chord and p+12 not in chord for p in line)
                or any(end-t > 1.5*pulse for _, end, _, _ in notes)):
            run = []
            continue
        positions = {min((f for _, f in grip if f), default=0)
                     for grip in placements(keys, tuning, 0)}
        if not positions:
            run = []
            continue
        if (not run or i != run[-1][0]+1 or t-run[-1][1] > pulse
                or not positions.intersection(run[-1][4])):
            run = []
            runs.append(run)
        run.append((i, t, notes, keys, positions))
    moved = {}
    for run in runs:
        if len(run) < 3:
            continue
        # An octave passing through changing harmonies can be a real melody.
        # Only reunite a line inside a common, playable hand shape.
        union = tuple(sorted({p for _, _, _, keys, _ in run for p in keys}))
        if not placements(union, tuning, 0):
            continue
        for i, t, notes, _, _ in run:
            for _, end, p, velocity in notes:
                moved[t, p] = (rows[i][0], end, p, velocity)
    if not moved:
        return parts
    return sorted([*rhythm, *moved.values()]), [n for n in solo if (n[0], n[2]) not in moved]


def _octave_continuity(result, peaks, roots, grips, strengths, upper, spectrum, pulse,
                       partials=None):
    """Check octave runs across chord changes without copying a rhythm pattern."""
    from playing_position import placements

    anchors = defaultdict(list)
    for k, (voice, _, _) in result.items():
        if len(voice) == 2:
            anchors[voice[0]].append(k)
    # Use only the original detections as neighbours. A weak attack cannot
    # recursively provide evidence for the next one.
    options = {}
    for p, hits in anchors.items():
        if len(hits) < 2:
            continue
        j = p - 36
        hits = np.asarray(sorted(hits))
        tuning = (40, 45, 50, 55, 59, 64)
        if not placements((p, p+12), tuning, 0):
            continue
        for i in np.flatnonzero(strengths[:, j] >= .28):
            k = int(peaks[i])
            r = int(roots[i])
            if grips[i, r] < .18 or r >= j:
                continue
            local = hits[(hits != k) & (abs(hits-k) <= 300*pulse)]
            if len(local) < 2:
                continue
            current = result.get(k)
            shared = (j-r) % 12 in (0, 7)
            # For an ambiguous chord tone, require the same independent
            # line on both sides and an audible upper attack outside the grip.
            excess = partials is not None and partials[i, j] > 0
            between = local[0] < k < local[-1]
            if shared and not between and not excess:
                continue
            if current and current[0][0] != p and not (
                    excess and strengths[i, j] > strengths[i, current[0][0]-36]):
                continue
            band = p+12-24
            level = spectrum[i, band]
            neighbours = max(spectrum[i, band-1], spectrum[i, band+1])
            if level <= neighbours or level < .10 * spectrum[i].max():
                continue
            # A harmonic peak alone also occurs for a single plucked string.
            # Demand independent onset support at the upper pitch.
            attack = upper[i, j+12]
            if not excess and attack < .5 * np.median(upper[peaks.searchsorted(local), j+12]):
                continue
            if shared and not excess and attack < .1:
                continue
            support = max(attack, partials[i, j] if excess else 0.)
            score = strengths[i, j] * support * level / (spectrum[i].max() + 1e-8)
            if score > options.get(k, (0,))[0]:
                options[k] = (score, (p, p+12), r+36, strengths[i])
    result.update({k: entry[1:] for k, entry in options.items()})


def parallel_voice(obs, pulse):
    """Follow an inner voice across changing fifths when the separator drops it."""
    from playing_position import placements
    from scipy.signal import find_peaks

    keys = np.arange(36, 89)
    onset = obs["onset"][:, keys-21]
    frame = maximum_filter1d(obs["frame"][:, keys-21], 9, axis=0)
    peaks = find_peaks((onset * frame).max(1), height=.3, distance=8)[0]
    if len(peaks) < 6 or pulse <= 0:
        return {}
    strengths = maximum_filter1d(onset, 7, axis=0)[peaks] * frame[peaks]
    # Establish a sounding root, fifth and octave independently at each
    # strike. A chord change alone is not evidence of a second player.
    grips = np.minimum.reduce([strengths[:, :-12], strengths[:, 7:-5], strengths[:, 12:]])
    roots = grips.argmax(1)
    times = peaks / 100
    candidates = []
    for i, r in enumerate(roots):
        if grips[i, r] < .18:
            continue
        others = [int(j) for j in np.flatnonzero(strengths[i] >= .28)
                  if j > r and j+12 < len(keys) and (j-r) % 12 not in (0, 7)]
        if not others:
            continue
        j = max(others, key=lambda q: strengths[i, q])
        candidates.append((i, int(r), j))
    if len(candidates) < 6:
        return {}
    spectrum = _pitch_spectrum(obs["stereo"], peaks*160 + 800)
    upper = maximum_filter1d(onset, 7, axis=0)[peaks]
    evidence = []
    for i, r, j in candidates:
        p = int(keys[j])
        level = spectrum[i, p+12-24]
        peak = level >= max(spectrum[i, p-13], spectrum[i, p-11])
        reinforced = peak and level > .15 * spectrum[i].max() and upper[i, j+12] > .1
        evidence.append((i, r, j, reinforced))
    result = {}
    tuning = (40, 45, 50, 55, 59, 64)
    for i, r, j, reinforced in evidence:
        near = [(a, b, c, d) for a, b, c, d in evidence
                if abs(times[a]-times[i]) <= 4*pulse and abs(c-j) <= 2]
        if len(near) < 6 or sum(d for _, _, _, d in near) < 2:
            continue
        # Repeated extensions fixed to the same chord shape are ambiguous.
        if sum(b != r and (c-b) % 12 != (j-r) % 12 for _, b, c, _ in near) < 2:
            continue
        p = int(keys[j])
        voice = (p, p+12) if reinforced else (p,)
        if placements(voice, tuning, 0):
            result[int(peaks[i])] = (voice, int(keys[r]), strengths[i])
    # Shift the window for delayed upper strings. A new attack on multiple
    # reinforced even partials can survive a weak neural octave activation.
    if any(len(v[0]) == 2 for v in result.values()):
        later = _pitch_spectrum(obs["stereo"], peaks*160 + 1440)
        partials = octave_evidence(obs["stereo"], times, keys[:-12])
        _octave_continuity(result, peaks, roots, grips, strengths, upper,
                           np.maximum(spectrum, later), pulse, partials)
    return result


def recover_parallel_voice(hands, extra, obs, pulse):
    """Retain the backing grip and its separate melody at measured attacks."""
    from playing_position import placements

    result = {}
    for k, (voice, root, strengths) in parallel_voice(obs, pulse).items():
        t = k / 100
        if any(abs(t-n[0]) < .07 for n in extra):
            continue
        group = [[n for n in hand if abs(t-n[0]) < .055] for hand in hands]
        grip = (root, root+7, root+12)
        conflict = {n[1] for n in group[1]} - set(grip + voice)
        if conflict:
            # A spurious upper harmonic can be paired with a grip note.
            # Keep independently supported notes and unrelated solo lines.
            old_voice = {n[1] for n in group[1]}
            if (len(voice) != 2 or len(old_voice) != 2 or len(conflict) != 1
                    or max(old_voice)-min(old_voice) != 12 or min(old_voice) not in grip
                    or max(old_voice) not in conflict or not 36 <= max(old_voice) <= 88
                    or strengths[max(old_voice)-36] >= .18):
                continue
        # A pitch shared by both shapes needs only one attack in the score.
        backing = sorted(({n[1] for n in group[0]} | set(grip)) - set(voice))
        tuning = (min(40, backing[0]), 45, 50, 55, 59, 64)
        if not placements(tuple(backing), tuning, 0):
            continue
        for hand, old, notes in zip(hands, group, (backing, voice), strict=True):
            for n in old:
                hand.remove(n)
            for p in notes:
                prior = next((n for n in old if n[1] == p), None)
                if prior is not None and hand is hands[0]:
                    hand.append(prior)
                else:
                    hand.append((t, p, .3 + .55 * float(strengths[p-36])))
        result[t] = voice
    if result:
        for hand in hands:
            hand.sort()
    return result


def recover_solo_attacks(hands, extra, obs, contour):
    """Look between chord attacks using the unthresholded guitar detector."""
    from scipy.signal import find_peaks

    pitch, confidence, energy = contour
    wave = obs["role_wave"]
    onset, frame = obs["onset"], obs["frame"]
    occupied = np.zeros(len(onset), bool)
    existing = defaultdict(list)
    for role, hand in enumerate(hands):
        for t, p, _ in hand:
            k = round(t * 100)
            existing[p].append(k)
            if role:
                occupied[max(0, k-6):k+7] = True
    for t, _, _, _ in extra:
        k = round(t * 100)
        occupied[max(0, k-6):k+7] = True
    candidates = []
    for p in range(40, 89):
        column = onset[:, p-21]
        for k in find_peaks(column, height=.15, distance=7)[0]:
            if occupied[k] or any(abs(k-j) <= 6 for j in existing[p]):
                continue
            i = (k+1)//2
            if i < 3 or i+5 > len(pitch):
                continue
            after = slice(i+1, i+5)
            previous = slice(i-3, i)
            match = (abs(pitch[after]-p) <= .5) & (confidence[after] > .5)
            if match.sum() < 3 or frame[k:k+9, p-21].max() < .5:
                continue
            # Compressed legato lines may change pitch without getting louder.
            moving = ((abs(pitch[previous]-p) > .75) & (confidence[previous] > .5)).sum() >= 2
            if not moving and energy[after].max() <= 1.2 * np.median(energy[previous]):
                continue
            block = wave[k*160:(k+9)*160]
            if np.linalg.norm(block[:, 1]) <= .25 * np.linalg.norm(block[:, 0]):
                continue
            candidates.append((float(column[k]), int(k), p))
    found = {}
    for strength, k, p in sorted(candidates, reverse=True):
        if not occupied[k]:
            hands[1].append((k/100, p, .3 + .55 * strength))
            occupied[max(0, k-6):k+7] = True
            found[k/100] = (p,)
    if found:
        hands[1].sort()
    return found


def verify_solo(rows, route, wave, extra, *, contour=None):
    """Route measured attacks only. A dominant F0 cannot veto a double stop."""
    from playing_position import placements
    from solo_contour import track

    if not rows or not np.any(wave[:, 1]):
        return {}
    if contour is None:
        contour = track(np.ascontiguousarray(wave[:, 1], dtype="f"))
    pitch, confidence, energy = contour
    tuning = (min(40, min(min(keys) for _, keys, _ in rows)), 45, 50, 55, 59, 64)
    accepted = {}
    for i, (t, keys, _) in enumerate(rows):
        low, high = route[i]
        if len(high) > 1 or len(keys) < 2 or set(low + high) != set(keys):
            continue
        if any(abs(n[0]-t) < .06 for n in extra):
            continue
        start = round(t * 50)
        stop = min(start + 6, len(pitch))
        if i + 1 < len(rows):
            stop = min(stop, round(rows[i+1][0] * 50))
        window = slice(start+1, stop)
        if stop-start < 4:
            continue
        p = round(float(np.median(pitch[window])))
        if p not in low or p < 40:
            continue
        reliable = (abs(pitch[window] - p) < .5) & (confidence[window] > .5)
        if reliable.sum() < 3:
            continue
        previous = energy[max(0, start-3):start]
        if previous.size and energy[window].max() <= 1.2 * np.median(previous):
            continue
        block = wave[start*320:stop*320]
        if np.linalg.norm(block[:, 1]) < .25 * np.linalg.norm(block[:, 0]):
            continue
        other = tuple(sorted(set(keys) - {p}))
        if not placements(other, tuning, 0) or not placements((p,), tuning, 0):
            continue
        route[i] = (list(other), [p])
        accepted[t] = (p,)
    return accepted


def joint_hands(rows, score, fallback):
    """Project the three score chains onto actual, unquantized string attacks."""
    from playing_position import placements
    from tonal_context import CHORDS

    times = score["time"]
    tuning = (min([40] + [min(keys) for _, keys, _ in rows]), 45, 50, 55, 59, 64)
    result = []
    for (t, keys, _), (low, high) in zip(rows, fallback, strict=True):
        i = min(len(times)-1, int(times.searchsorted(t)))
        if i and abs(times[i-1] - t) < abs(times[i] - t):
            i -= 1
        p = score["lead"][i]
        c = score["chord"][i]
        bass = score["bass"][i]
        # A repeated chord may contain the melody pitch. Require actual
        # separation evidence or independent motion across adjacent slots.
        around = score["lead"][max(0, i-2):i+3]
        motion = np.any((around > 0) & (around != p) & (abs(around-p) <= 5))
        ratio = score["ratio"][i, p-36] if p >= 36 else 0.
        if p in keys and len(high) <= 1 and score["confidence"][i] >= .5:
            backing = tuple(q for q in keys if q != p)
            distinct = c < 24 and not CHORDS[c, p % 12]
            strong = ratio > .65 and (motion or distinct)
            if (strong or (distinct and motion and ratio > .4)) and (
                    not backing or placements(backing, tuning, 0)):
                low, high = list(backing), [int(p)]
        elif (len(high) == 1 and len(low) >= 2 and c < 24
              and score["pattern"][i] and bass > 0 and CHORDS[c, bass % 12]
              and all(CHORDS[c, q % 12] for q in keys)
              and 36 <= high[0] <= 88 and score["ratio"][i, high[0]-36] < .25
              and high[0] not in around and placements(tuple(keys), tuning, 0)):
            low, high = list(keys), []
        result.append((low, high))
    return result


def collect_strums(parts, descs, sequence, secondary, axis, width, layers=()):
    """Consolidate interleaved chord attacks only when the two hands alternate."""
    freed = {}
    tracks = None
    blocks = defaultdict(list)
    for row in parts[3]:
        _, src, j = row
        blocks[int(descs[src]["bars"][j])].append(row)
    for bar, block in blocks.items():
        if (
            not 0 < bar < len(sequence) - 1
            or sequence[bar] != "strum"
            or secondary[bar] != "strum"
        ):
            continue
        neighbors = secondary[bar - 1], secondary[bar + 1]
        if "strum" in neighbors:
            continue
        if len(block) < 2:
            continue
        left, right = axis[bar * width], axis[(bar + 1) * width]
        primary = [g.time for g, _, _ in parts[0] if left <= g.time < right]
        if not primary:
            continue
        occupied = [g.time for g, _, _ in parts[0] + parts[2]]
        times = sorted(g.time for g, _, _ in block)
        if not (min(primary) < times[0] or max(primary) > times[-1]):
            continue
        if any(abs(t - a) < 0.085 for t in times for a in occupied):
            continue
        if any(t < times[-1] and t > times[0] for t in primary):
            continue
        if not all(
            fits_grid(t, occupied + times[:j], axis) for j, t in enumerate(times)
        ):
            continue
        if neighbors != ("pick", "pick"):
            # Before counterpoint recovery a real lead can be labelled as rests.
            # Only bridge a bounded hole with a moving voice over the chords.
            if not (min(primary) < times[0] and max(primary) > times[-1]):
                continue
            if sequence[bar - 1] != "strum" or sequence[bar + 1] != "strum":
                continue
            if tracks is None:
                tracks = [list(ridges(layer)) for layer in layers]
            pulse = (right - left) / width
            scores = {}
            for src, track in enumerate(tracks):
                peaks = [
                    (t, p, v)
                    for t, _, p, v, _ in track
                    if times[0] - 0.08 <= t < right and v > 0.65
                ]
                if any(
                    0.1 < u - t < pulse and 0 < abs(p - q) <= 7
                    for t, p, _ in peaks
                    for u, q, _ in peaks
                ):
                    scores[src] = sum(v for _, _, v in peaks)
            if not scores:
                continue
            freed[bar] = max(scores, key=scores.get)
        moved = {id(row[0]) for row in block}
        parts[0].extend(block)
        parts[0].sort(key=lambda r: r[0].time)
        parts[3][:] = [r for r in parts[3] if id(r[0]) not in moved]
        secondary[bar] = "rest"
    return freed


def ridges(layer):
    """A pitch must become prominent and remain pitched across several frames."""
    if "continuous" not in layer or not len(layer["time"]):
        return
    frame = layer["frame"]
    density = layer["continuous"]
    i, j = np.where(
        (density >= 0.23) & (density == maximum_filter1d(density, 9, axis=0))
    )
    valid = (j >= 36) & (j <= 67) & (i >= 16) & (i + 18 < len(frame))
    i, j = i[valid], j[valid]
    after = np.mean([frame[i + k, j] for k in range(3, 14)], axis=0)
    before = np.mean([frame[i - k, j] for k in range(3, 13)], axis=0)
    valid = (after > 0.62) & (after - before > 0.24)
    wave = layer["waveform"]
    window = np.hanning(1920)
    for k, key in zip(i[valid], j[valid], strict=True):
        # Three overlapping spectra prevent a single transient from passing.
        start = k * 160
        if start + 2880 > len(wave):
            continue
        blocks = np.stack(
            [
                wave[start + offset : start + offset + 1920]
                for offset in (-1920, 0, 480, 960)
            ]
        )
        mag = abs(np.fft.rfft(blocks * window, 4096))
        center = round(440 * 2 ** ((key + 21 - 69) / 12) * 4096 / 16000)
        peak = mag[:, center - 2 : center + 3].max(1)
        floor = mag[:, 15:650].max(1)
        local = np.maximum(mag[:, center - 5], mag[:, center + 5])
        good = (peak > 1.3 * local) & (peak > 0.36 * floor) & (peak > 1.8 * peak[0])
        # A quieter attack can grow into the dominant note after the
        # strum transient. Require a sustained fundamental, not one bin.
        emerging = (
            density[k, key] > 0.5
            and peak[1:].max() > 0.8 * floor[1:].max()
            and np.all(peak[1:] > 0.48 * floor[1:])
            and np.median(peak[1:]) > 1.25 * peak[0]
            and np.all(peak[1:] > local[1:])
        )
        if not emerging and good[1:].sum() < 2:
            continue
        # The upper partial of a lower string may rise with its parent.
        active = density[k - 3 : k + 4].max(0)
        if any(
            active[key - d] > 0.75 * active[key]
            and frame[k + 6, key - d] - frame[k - 6, key - d] > 0.35
            for d in (12, 19, 24)
        ):
            continue
        last = k + 12
        while last < len(frame) and frame[last, key] > 0.42:
            if density[last, key] > 0.5 and frame[last - 3, key] < 0.55:
                break
            last += 1
        # A grip can keep the pitch classifier open after the melodic
        # string has stopped. Follow the partial itself until it fades.
        if last - k > 18:
            samples = wave[start : min(len(wave), 160 * last + 960)]
            chunks = np.lib.stride_tricks.sliding_window_view(samples, 1920)[::640]
            spec = abs(np.fft.rfft(chunks * window, 4096))
            partial = spec[:, center - 2 : center + 3].max(1)
            quiet = partial < np.maximum(
                0.14 * peak[1:].max(), 0.08 * spec[:, 15:650].max(1)
            )
            drop = np.flatnonzero(quiet[2:-1] & quiet[3:])
            if len(drop):
                last = min(last, k + 4 * (int(drop[0]) + 3))
        yield (
            float(k / 100),
            float(last / 100),
            int(key + 21),
            float(np.median(peak[1:] / (1e-9 + floor[1:]))),
            float(density[k, key]),
        )


def follow(rows, rhythm, main, layers, axis, width, secondary, freed=None):
    if not rows or not main:
        return
    grips = defaultdict(set)
    for n in main:
        grips[n[0]].add(n[2])
    chords = np.array(sorted(t for t, keys in grips.items() if len(keys) >= 3))
    if not len(chords):
        return
    anchors = sorted(
        (g.time, g.notes[0][2], src) for g, src, _ in rows if len(g.notes) == 1
    )
    pulse = np.median(np.diff(axis))
    for src, layer in enumerate(layers):
        points = list(ridges(layer))
        for t, end, p, level, confidence in points:
            if not axis[0] <= t < axis[-1]:
                continue
            bar = int(
                attack_beats(np.interp(t, axis, np.arange(len(axis))), axis) // width
            )
            if not 0 <= bar < len(secondary) or secondary[bar] not in ("rest", "pick"):
                continue
            active = chords[abs(chords - t) < pulse]
            if len(active) < 2 or any(abs(t - g.time) < 0.095 for g, _, _ in rhythm):
                continue
            # A tone shared with the grip can still be a new melodic
            # attack when the same chord was already playing underneath.
            overlap = [p in grips[a] for a in active]
            bridge = freed and freed.get(bar) == src and level > 0.65
            if not bridge and any(overlap) and (sum(overlap) < 2 or level < 0.55):
                continue
            nearby = [
                (a, q)
                for a, q, s in anchors
                if s == src and 0.09 < abs(a - t) < 3 * pulse and abs(p - q) <= 8
            ]
            before = [q for a, q in nearby if a < t]
            after = [q for a, q in nearby if a > t]
            moving = any(
                0.1 < abs(t - a) < 2 * pulse and 0 < abs(q - p) <= 7
                for a, _, q, _, _ in points
            )
            if not (
                bridge
                and moving
                or before
                and after
                and len(set(before + after + [p])) >= 2
                or nearby
                and moving
                and len(nearby) >= 2
            ):
                continue
            close = [(g, s) for g, s, _ in rows if abs(g.time - t) < 0.09]
            if close:
                # A real simultaneous bass and upper attack can be
                # fingered together. Never discard the bass to add it.
                if len(close) != 1 or not before or not after or not moving:
                    continue
                g, s = close[0]
                if (
                    s != src
                    or len(g.notes) != 1
                    or abs(t - g.time) > 0.04
                    or confidence < 0.45
                ):
                    continue
                low = g.notes[0][2]
                if not (
                    7 <= p - low <= 17
                    and low < min(before[-1], after[0]) - 4
                    and level > 0.52
                ):
                    continue
                if any(p in grips[a] for a in active if abs(a - t) < 0.08):
                    continue
                g.notes = [*g.notes, (g.time, end, p, 0.3 + 0.45 * confidence)]
                g.score = g.score.copy()
                g.score[p - 21] = confidence
                g.pair = True
                continue
            if not fits_grid(t, [g.time for g, _, _ in rows + rhythm], axis):
                continue
            j = int(np.argmin(abs(layer["time"] - t)))
            score = np.zeros(88)
            score[p - 21] = confidence
            g = Attack(t, score, score, score, [(t, end, p, 0.3 + 0.45 * confidence)])
            rows.append((g, src, j))
            secondary[bar] = "pick"
    rows.sort(key=lambda r: r[0].time)
