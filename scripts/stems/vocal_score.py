"""Monophonic singing melody from the existing mono 16 kHz vocal stem."""
import warnings
from concurrent.futures import ThreadPoolExecutor
from itertools import pairwise

import numpy as np
from pulse import PPQ

RATE = 16000
HOP = RATE // 100
WINDOW = 800
LOW, HIGH = 36, 84  # C2 to C6


def harmonic_filters():
    # Compare energy around each harmonic with the surrounding spectrum.
    # A subharmonic explains the same peaks but leaves empty low harmonics.
    fundamental = 440*2**((np.arange(LOW, HIGH+1)-69)/12)
    bins = np.arange(512)*RATE/2048
    partials = fundamental[:, None]*np.arange(1, 7)
    width = np.hypot(13, partials*.026)
    delta = (bins-partials[:, :, None])/width[:, :, None]
    filters = np.exp(-.5*delta**2)-.32*np.exp(-.5*(delta/2.9)**2)
    filters /= np.maximum(.6, filters.max(axis=2, keepdims=True))
    return filters.reshape(-1, len(bins)).T.astype("f")


def harmonics(x, filters):
    spectrum = np.abs(np.fft.rfft(x*np.hanning(WINDOW), 2048)[:, :512]).astype("f")
    # Flat broadband noise has no reliable pitch, even if a few bins happen
    # to line up with a harmonic series during a loud consonant.
    power = spectrum[:, 10:]**2+1e-12
    flatness = np.exp(np.log(power).mean(axis=1))/power.mean(axis=1)
    spectrum /= np.maximum(spectrum.max(axis=1, keepdims=True), 1e-6)
    peaks = np.maximum(0, spectrum @ filters).reshape(len(x), -1, 6)
    peaks = np.minimum(1, peaks/2.3)
    # Give the second and third partials a vote even for a missing fundamental.
    support = (.31*peaks[:, :, 0]+.32*peaks[:, :, 1]+.30*peaks[:, :, 2]
               +.12*peaks[:, :, 3:].sum(axis=2))
    return support*np.clip((.5-flatness[:, None])/.2, 0, 1)


def evidence(audio):
    frames = np.lib.stride_tricks.sliding_window_view(
        np.pad(audio, WINDOW//2), WINDOW)[::HOP]
    levels = np.empty(len(frames))
    scores = np.zeros((len(frames), HIGH-LOW+1), dtype="f")
    # Normalized autocorrelation, using only the overlapping samples at each lag.
    lags = np.arange(247)
    filters = harmonic_filters()
    for start in range(0, len(frames), 512):
        x = frames[start:start+512]
        x = x-x.mean(axis=1, keepdims=True)
        power = np.abs(np.fft.rfft(x, 2048))**2
        ac = np.fft.irfft(power)[:, :len(lags)]
        energy = np.pad(np.cumsum(x*x, axis=1), ((0, 0), (1, 0)))
        levels[start:start+len(x)] = np.sqrt(energy[:, -1]/WINDOW)
        norm = energy[:, WINDOW-lags]+energy[:, -1:]-energy[:, lags]
        r = 2*ac/np.maximum(norm, 1e-8)
        peaks = (r[:, 15:-1] >= .48) & (r[:, 15:-1] > r[:, 14:-2]) & (
            r[:, 15:-1] >= r[:, 16:])
        i, lag = np.nonzero(peaks)
        lag += 15
        a, b, c = r[i, lag-1], r[i, lag], r[i, lag+1]
        period = lag+.5*(a-c)/(a+c-2*b)
        pitch = 69+12*np.log2(RATE/(440*period))
        # Prefer the shortest strong period over integer multiples of it.
        first = np.zeros(len(x))
        np.maximum.at(first, i, b)
        strong = b >= .9*first[i]
        shortest = np.full(len(x), WINDOW)
        np.minimum.at(shortest, i[strong], lag[strong])
        quality = b-.14*(lag > shortest[i])
        for key in (np.floor(pitch).astype(int), np.ceil(pitch).astype(int)):
            valid = (LOW <= key) & (key <= HIGH)
            value = quality-.38*(pitch-key)**2
            np.maximum.at(scores, (start+i[valid], key[valid]-LOW), value[valid])
        batch = scores[start:start+len(x)]
        spectral = harmonics(x, filters)
        batch[:] = np.maximum(.81*batch+.32*spectral, .74*spectral)
    return levels, scores


def melody(levels, scores):
    # Global path through semitone bins and silence. Switching cost discourages
    # short excursions during vibrato without simply rounding every frame.
    floor = max(.002, .10*np.percentile(levels, 95))
    # Estimate the local register from clear vowels. A weak fundamental can
    # make twice the actual pitch win on a neighbouring syllable.
    clear = (scores.max(axis=1) > .88) & (levels >= floor)
    votes = np.zeros_like(scores)
    votes[clear, scores[clear].argmax(axis=1)] = 1
    counts = np.pad(votes.cumsum(axis=0), ((1, 0), (0, 0)))
    frames = np.arange(len(levels))
    local = counts[np.minimum(frames+151, len(levels))]-counts[np.maximum(frames-150, 0)]
    total = local.sum(axis=1)
    center = (local.cumsum(axis=1) >= total[:, None]/2).argmax(axis=1)
    distance = np.abs(np.arange(scores.shape[1])-center[:, None])
    weights = np.maximum(scores-.46, -.38)
    uncertain = (total[:, None] > 25) & (scores < .96)
    weights -= uncertain*np.clip((distance-6)*.036, 0, .26)
    weights[levels < floor] = -.5
    weights = np.column_stack((weights, np.zeros(len(weights))))
    silence = weights.shape[1]-1
    state = np.zeros(silence+1)
    back = np.empty(weights.shape, dtype=np.int16)
    keys = np.arange(silence+1)
    transitions = 1.55+np.minimum(2.8, .20*np.maximum(0, np.abs(keys[:, None]-keys)-4))
    transitions[silence, :] = transitions[:, silence] = 1.3
    np.fill_diagonal(transitions, 0)
    for i, row in enumerate(weights):
        options = state-transitions
        back[i] = options.argmax(axis=1)
        state = options[keys, back[i]]+row
    path = np.empty(len(weights), dtype=int)
    k = state.argmax()
    for i in reversed(range(len(path))):
        path[i] = 0 if k == silence else k+LOW
        k = back[i, k]
    # A loud second harmonic can displace the last syllable by an octave.
    # Require evidence for the alternative and a much smaller melodic step.
    edges = np.r_[0, np.flatnonzero(np.diff(path))+1, len(path)]
    for a, b in pairwise(edges):
        if not path[a] or b-a > 100:
            continue
        before = path[max(0, a-35):a]
        after = path[b:b+35]
        neighbours = []
        if before.any():
            neighbours.append(before[before > 0][-1])
        if after.any():
            neighbours.append(after[after > 0][0])
        if not neighbours or max(neighbours)-min(neighbours) > 5:
            continue
        if min(abs(path[a]-n) for n in neighbours) < 9:
            continue
        alternate = path[a]+(12 if path[a] < neighbours[0] else -12)
        if LOW <= alternate <= HIGH and abs(alternate-np.mean(neighbours)) <= 5:
            support = scores[a:b, alternate-LOW]
            gain = scores[a:b, path[a]-LOW]-support
            if np.median(support) > .54 and np.median(gain) < (.16 if b-a <= 55 else .09):
                path[a:b] = alternate
    recover_syllables(path, levels, scores, floor)
    return path


def recover_syllables(path, levels, scores, floor):
    """Look for short vowels and less periodic unison shouts inside gaps."""
    original = path.copy()
    active = (original == 0) & (levels > 2*floor)
    edges = np.flatnonzero(np.diff(np.r_[False, active, False]))
    for first, last in edges.reshape(-1, 2):
        if last-first < 6:
            continue
        context = original[max(0, first-90):last+90]
        voiced = context[context > 0]
        if len(voiced) < 8:
            continue
        distance = np.abs(np.arange(LOW, HIGH+1)-np.median(voiced))
        nearby = original[max(0, first-20):last+20]
        if nearby.any():
            distance = np.maximum(distance, np.abs(np.arange(LOW, HIGH+1)
                                                   -np.median(nearby[nearby > 0]))-2)
        evidence = scores[first:last]
        # Pool slight differences of intonation between voices. Keep the
        # exact pitch dominant so a slide doesn't become a new harmony.
        pooled = evidence.copy()
        np.maximum(pooled[:, 1:], .72*evidence[:, :-1], out=pooled[:, 1:])
        np.maximum(pooled[:, :-1], .72*evidence[:, 1:], out=pooled[:, :-1])
        sums = np.pad(np.cumsum(pooled, axis=0), ((1, 0), (0, 0)))
        frames = np.arange(len(evidence))
        left, right = np.maximum(0, frames-3), np.minimum(len(evidence), frames+4)
        strength = (sums[right]-sums[left])/(right-left)[:, None]
        strength -= np.clip(distance-4, 0, 10)*.027
        best = strength.argmax(axis=1)
        valid = strength[frames, best] >= .44
        # Repeated noisy peaks alone are insufficient. For shouts require
        # a sustained, loud core and a pitch that stands out over other bins.
        loud = levels[first:last] >= 5.5*floor
        bounds = np.flatnonzero(np.diff(np.r_[False, loud, False]))
        for a, b in bounds.reshape(-1, 2):
            if b-a < 13 or valid[a:b].mean() > .3:
                continue
            window = min(18, b-a)
            averages = (sums[a+window:b+1]-sums[a:b-window+1])/window
            averages -= np.clip(distance-4, 0, 10)*.027
            offset, key = np.unravel_index(averages.argmax(), averages.shape)
            core = pooled[a+offset:a+offset+window, key]
            if (averages[offset, key] < .315 or np.mean(core > .25) < .65 or
                    averages[offset, key]-np.median(averages[offset]) < .14):
                continue
            start, stop = a+offset, a+offset+window
            while start > a and strength[start-1, key] > .28:
                start -= 1
            while stop < b and strength[stop, key] > .28:
                stop += 1
            path[first+start:first+stop] = key+LOW
        bounds = np.flatnonzero(np.diff(np.r_[False, valid, False]))
        for a, b in bounds.reshape(-1, 2):
            if b-a < 4:
                continue
            key = strength[a:b].mean(axis=0).argmax()
            if a and pooled[a-1, key] >= .45:
                a -= 1
            if b < len(pooled) and pooled[b, key] >= .45:
                b += 1
            if b-a >= 6 and np.median(pooled[a:b, key]) >= .45:
                path[first+a:first+b] = key+LOW
        # Don't introduce an octave jump to fill an uncertain gap.
        anchors = []
        before = original[max(0, first-15):first]
        after = original[last:last+15]
        if before.any():
            anchors.append(before[before > 0][-1])
        if after.any():
            anchors.append(after[after > 0][0])
        fill = path[first:last]
        for anchor in anchors:
            fill[np.abs(fill-anchor) >= 10] = 0


def syllable_edges(path, levels):
    # A consonant can interrupt one vowel without changing its pitch.
    cuts = np.diff(path) != 0
    for i in np.flatnonzero((levels[1:-1] < levels[:-2]) & (levels[1:-1] <= levels[2:]))+1:
        if not path[i] or i < 7 or i+7 > len(path) or cuts[i-7:i+6].any():
            continue
        peak = min(levels[i-7:i].max(), levels[i+1:i+7].max())
        if levels[i] < .32*peak:
            cuts[i-1] = True
    return np.r_[0, np.flatnonzero(cuts)+1, len(path)]


def boundary_peaks(values, threshold):
    runs = np.flatnonzero(np.diff(np.r_[False, values > threshold, False]))
    return [2*(a+int(values[a:b].argmax())) for a, b in runs.reshape(-1, 2)]


def refine(path, levels, scores, probabilities):
    """Use phoneme timing to repair dropouts, retaining measured pitch changes."""
    activity = np.repeat(probabilities[:, 2], 2)[:len(path)]
    starts = boundary_peaks(probabilities[:, 0], .25)
    stops = np.array(boundary_peaks(probabilities[:, 1], .3))
    reference = max(.002, np.percentile(levels, 95))
    cuts = []
    original = path.copy()
    for start, limit in zip(starts, starts[1:]+[len(path)]):
        if limit-start < 6:
            continue
        releases = stops[(stops >= start+5) & (stops < limit)]
        end = limit
        if len(releases):
            end = min(limit, releases[probabilities[releases//2, 1].argmax()]+2)
        while end > start and activity[end-1] < .32:
            end -= 1
        if end-start < 6 or activity[start:end].mean() < .52:
            continue
        segment = path[start:end]
        evidence = scores[start:end]
        # Use the core of the vowel rather than a consonant or release glide.
        weights = (.2+np.hanning(len(segment)))*activity[start:end]
        support = np.average(evidence, weights=weights, axis=0)
        votes = np.bincount(segment, weights=weights, minlength=HIGH+1)[LOW:]
        ranking = support+.25*votes/weights.sum()
        region = original[max(0, start-45):end+45]
        nearby_notes = region[region > 0]
        if not len(nearby_notes):
            continue
        distance = np.abs(np.arange(LOW, HIGH+1)-np.median(nearby_notes))
        key = int((ranking-.04*np.maximum(0, distance-4)).argmax())
        anchored = (segment == key+LOW).any()
        plausible = distance[key] <= 7
        if (anchored or plausible) and support[key] >= .36 and np.mean(levels[start:end]) > .17*reference:
            # Only bridge weak frames near a verified vowel. Keep distinct
            # sustained notes, even if sung together on a single syllable.
            core = (evidence[:, key] > .38) & (levels[start:end] > .12*reference)
            nearby = np.convolve(core, np.ones(5), mode="same") > 0
            audible = levels[start:end] > .1*reference
            segment[(segment == 0) & nearby & audible & (activity[start:end] > .45)] = key+LOW
        if probabilities[start//2, 0] > .45:
            cuts.append(start)

    # Don't let a proposed extension add a register jump next to a measured note.
    filled = (original == 0) & (path != 0)
    for a, b in np.flatnonzero(np.diff(np.r_[False, filled, False])).reshape(-1, 2):
        around = original[max(0, a-20):b+20]
        if np.any((around > 0) & (np.abs(around-path[a]) >= 10)):
            path[a:b] = 0

    # Reject isolated short bursts with neither singing nor stable periodicity.
    edges = np.r_[0, np.flatnonzero(np.diff(path))+1, len(path)]
    for a, b in pairwise(edges):
        if (path[a] and b-a <= 25 and activity[a:b].mean() < .16
                and levels[a:b].mean() < .25*reference
                and scores[a:b, path[a]-LOW].mean() < .6):
            path[a:b] = 0
    edges = set(syllable_edges(path, levels))
    for start in cuts:
        if start >= 6 and start+6 <= len(path) and path[start] and all(
                i not in edges for i in range(start-5, start+6)):
            edges.add(start)
    return np.array(sorted(edges))


def boundaries(audio):
    # The desktop ensemble already loads CUDA PyTorch. Keep CPU-only exports
    # independent of it, including when the optional checkpoint is absent.
    import torch
    if not torch.cuda.is_available():
        return None
    from vocal_boundaries import WEIGHTS, predict
    if not WEIGHTS.is_file():
        return None
    try:
        return predict(audio)
    except (OSError, RuntimeError, ValueError, KeyError) as error:
        warnings.warn(f"Using acoustic vocal timing: {error}", RuntimeWarning)
        return None


def melodic_phrases(path, levels, scores, edges, probabilities, seconds, ticks,
                    *, fast_syllables=False):
    """Join pitch tracker fragments before rounding their edges to the score."""
    onsets = np.zeros(len(path))
    if probabilities is not None:
        onsets[::2] = probabilities[:len(onsets[::2]), 0]
    # Use a fraction of the local quarter note, bounded in real time. A
    # thirty-second in a slow ballad can be a complete sung syllable.
    quarters = np.diff(seconds)*RATE/HOP*PPQ/np.diff(ticks)
    minimum = np.clip(np.interp(edges*HOP/RATE, seconds[:-1], quarters)*.29, 12, 19)
    sizes = dict(zip(edges, minimum))
    quiet = .06*np.percentile(levels, 95)
    articulated = set()
    if fast_syllables and probabilities is not None:
        # Check the original voiced frames before gaps are joined. A short
        # vowel can lead into a much louder syllable with its own onset.
        for a, b in pairwise(edges):
            key = path[a]
            if not key or a < 5 or not 6 <= b-a < sizes[a]:
                continue
            if path[a-1] or b >= len(path) or not path[b] or path[b] == key:
                continue
            if onsets[b-3:b+6].max(initial=0) < .55:
                continue
            core = levels[a:b]
            gap = a
            while gap > max(0, a-14) and not path[gap-1]:
                gap -= 1
            if (core.mean() <= 3*quiet or levels[gap:a+1].min() >= .32*core.max()
                    or scores[a:b, key-LOW].mean() < .7):
                continue
            # An onset detector can peak late during a continuous scoop.
            # For a neighbouring pitch require a fresh energy attack,
            # a break in periodicity, or a dip between two voiced cores.
            if abs(int(path[b])-int(key)) <= 2:
                landing_level = levels[b:b+8].max()
                valley = levels[b-3:b+4].min()
                if (valley > .6*min(core.max(), landing_level)
                        and landing_level < 2*np.median(core[-4:])
                        and scores[b-3:b+4].max(axis=1).min() > .5):
                    continue
            # A nearby stable occurrence supports this pitch independently
            # of the brief excursion. A scoop alone is insufficient.
            context = path[max(0, a-100):a-5]
            if np.count_nonzero(context == key) >= sizes[a]:
                articulated.add(a)
                # Absorption is processed shortest first. Keep the following
                # independently voiced pitch from being swallowed in turn.
                landing = path[b:b+10]
                if (np.count_nonzero(landing == path[b]) >= 8
                        and scores[b:b+10, path[b]-LOW].mean() >= .5
                        and probabilities[b//2:b//2+5, 2].mean() >= .5):
                    articulated.add(b)
    runs = []
    for a, b in pairwise(edges):
        if not path[a] or b-a < 6:
            continue
        key = int(path[a])
        if runs:
            start, end, previous = runs[-1]
            gap = a-end
            if gap <= min(14, sizes[a]):
                peak = min(levels[max(start, end-10):end].max(), levels[a:min(a+10, b)].max())
                valley = levels[max(start, end-3):a+3].min()
                onset = onsets[max(0, a-4):a+5].max()
                attack = valley < .32*peak or (valley < .72*peak and onset > .55)
                silence = np.count_nonzero(levels[end:a] <= quiet)
                if previous == key and not attack and silence < 5:
                    runs[-1][1] = b
                    continue
                if silence < 5:
                    runs[-1][1] = a
        runs.append([a, b, key])

    # Absorb the least stable excursions first. Never join across a rest.
    for i in sorted(range(len(runs)), key=lambda j: runs[j][1]-runs[j][0]):
        a, b, key = runs[i]
        if not key or b-a >= sizes[a] or a in articulated:
            continue
        left = i-1
        while left >= 0 and not runs[left][2]:
            left -= 1
        right = i+1
        while right < len(runs) and not runs[right][2]:
            right += 1
        neighbours = []
        if left >= 0 and runs[left][1] == a:
            neighbours.append(runs[left])
        if right < len(runs) and runs[right][0] == b:
            neighbours.append(runs[right])
        if not neighbours:
            continue
        target = min(neighbours, key=lambda n: (abs(n[2]-key), n[0]-n[1]))
        strength = scores[a:b, key-LOW].mean()
        onset = onsets[max(0, a-4):a+5].max()
        # A scoop often starts at a very clear pitch, then settles onto the
        # vowel within a single attack. Preserve separately articulated steps.
        if right < len(runs) and runs[right][0] == b and runs[right][1]-b >= 2*(b-a):
            landing = runs[right][2]
            separate = onsets[max(a+5, b-4):b+5].max(initial=0) > .4
            if (probabilities is not None and onset > .5 and not separate
                    and 0 < abs(landing-key) <= 3 and b-a <= .8*sizes[a]):
                runs[right][0] = a
                runs[i][2] = 0
                continue
        # A short glide into a longer vowel often shares its onset peak.
        glide = abs(target[2]-key) <= 2 and target[1]-target[0] > 2*(b-a)
        if b-a >= 9 and not glide and (strength > .81 or (onset > .55 and strength > .55)):
            continue
        if glide and b-a >= 12 and onset > .65 and strength > .7:
            continue
        if b-a >= 11 and abs(target[2]-key) > 2 and strength > .55:
            continue
        target[0], target[1] = min(a, target[0]), max(b, target[1])
        runs[i][2] = 0
        if len(neighbours) == 2 and neighbours[0][2] == neighbours[1][2]:
            neighbours[0][1] = neighbours[1][1]
            neighbours[1][2] = 0
    phrases = []
    for a, b, key in runs:
        if not key:
            continue
        if probabilities is not None and phrases:
            start, end, prev = phrases[-1]
            if (a > end and b-a < .6*sizes[a] and prev != key
                    and onsets[a-5:b].max(initial=0) < .12
                    and probabilities[a//2, 2] > probabilities[(b-1)//2, 2]+.4
                    and scores[a:b, key-LOW].mean() < .6):
                continue
            # A falling release may cross several semitones before the next
            # consonant. Don't retrigger it when there is no new onset.
            if (end == a and prev-key >= 3 and b-a <= 2*sizes[a]
                    and onsets[max(0, a-5):a+6].max() < .15
                    and (scores[a:b, key-LOW] > .65).mean() < .45
                    and levels[a:b].mean() < .7*levels[start:end].mean()):
                phrases[-1] = (start, b, prev)
                continue
        phrases.append((a, b, key))
    return phrases


def analyse_cpu(audio):
    levels, scores = evidence(audio)
    path = melody(levels, scores)
    return path, levels, scores, syllable_edges(path, levels), None, audio


def analyse_voice(audio, *, hybrid=False):
    if not hybrid:
        return analyse_cpu(audio)
    with ThreadPoolExecutor(1) as pool:
        job = pool.submit(boundaries, audio) if hybrid else None
        levels, scores = evidence(audio)
        path = melody(levels, scores)
        probabilities = job.result() if job else None
    edges = (refine(path, levels, scores, probabilities) if probabilities is not None
             else syllable_edges(path, levels))
    return path, levels, scores, edges, probabilities, audio


def notes(audio, clock, *, hybrid=False):
    return quantize(clock, *analyse_voice(audio, hybrid=hybrid))


def check_register(audio, path, scores, runs):
    """Test apparent downward octave jumps against odd and even partials."""
    padded = np.pad(audio, 640)
    hz = np.fft.rfftfreq(4096, 1/RATE)
    window = np.hanning(1280)
    sung = path[path > 0]
    if not len(sung):
        return
    register = np.median(sung)
    for i, (a, b, key) in enumerate(runs):
        if key+12 > HIGH or b-a < 8:
            continue
        context = np.r_[path[max(0, a-80):a], path[b:b+80]]
        voiced = context[context > 0]
        local = len(voiced) >= 20 and abs(np.median(voiced)-key-12) <= 3
        # A doubled vocal can fool the tracker for a whole phrase. Only
        # consider the other register if it fits the rest of the song.
        if not local and abs(register-key-12) > 3:
            continue
        if np.median(scores[a:b, key+12-LOW]) < (.5 if local else .35):
            continue
        # Odd harmonics are absent from a tone an octave higher. Do not
        # promote a real low vowel solely because its second harmonic is loud.
        centers = np.arange(a+2, b-1, max(3, (b-a)//64))*HOP
        frames = padded[centers[:, None]+np.arange(len(window))]
        spectrum = np.abs(np.fft.rfft(frames*window, 4096))
        f0 = 440*2**((key-69)/12)
        partials = []
        for harmonic in range(1, 9):
            width = min(.28*f0, max(12, .042*f0*harmonic))
            partials.append(spectrum[:, abs(hz-f0*harmonic) < width].max(axis=1))
        odd = np.max(partials[::2], axis=0)
        even = np.max(partials[1::2], axis=0)
        # Without local support, insist on the candidate fundamental
        # itself dominating the lower voice, not just a higher overtone.
        supported = odd*1.6 < even
        if not local:
            supported = (odd*3 < partials[1]) & (partials[0]*10 < partials[1])
        if np.mean(supported) >= .65:
            runs[i] = (a, b, key+12)


def articulated_runs(runs, probabilities):
    """Recover vowel releases and repeated syllables hidden by continuous pitch."""
    attacks = np.array(boundary_peaks(probabilities[:, 0], .35), dtype=int)
    releases = np.array(boundary_peaks(probabilities[:, 1], .35), dtype=int)
    activity = np.repeat(probabilities[:, 2], 2)
    result = []
    for a, b, key in runs:
        start = a
        # Require both a new attack and an actual break in voicing. A
        # pitch bend or a dip in the level alone must not retrigger a note.
        for attack in attacks[(attacks >= a+12) & (attacks <= b-10)]:
            if attack-start < 12 or activity[attack:attack+10].mean() < .5:
                continue
            gap = activity[max(start+6, attack-14):attack]
            if np.count_nonzero(gap < .35) < 4 or activity[start:attack].max() < .7:
                continue
            result.append((start, attack, key))
            start = attack
        result.append((start, b, key))

    for i, (a, b, key) in enumerate(result):
        # Offset peaks are centred just before the end of the vowel.
        candidates = releases[(releases >= max(a+6, b-24)) & (releases <= b-7)]
        for release in candidates[::-1]:
            end = release+2
            if (activity[release-6:release].mean() > .55
                    and activity[end:b].mean() < .35):
                result[i] = (a, end, key)
                break
    return result


def rhythmic_bounds(bounds, seconds, ticks, probabilities=None, *, measured=None):
    """Snap shared edges once. Prefer regular subdivisions within timing tolerance."""
    if not bounds:
        return []
    times, indices = np.unique(np.asarray(bounds).ravel(), return_inverse=True)
    attacks = np.zeros(len(times), dtype=bool)
    if probabilities is not None:
        # Align the start of the vowel and the previous release together.
        # Keep the original edge when there is no confident nearby attack.
        original = times.copy()
        peaks = np.asarray(boundary_peaks(probabilities[:, 0], .3), dtype=int)//2
        for j, i in enumerate(indices[::2]):
            frame = round(original[i]*50)
            # After a rest pitch tracking may lock on well into a vowel.
            # Do not extend this search across a connected pitch change.
            after_rest = not j or indices[2*j-1] != i
            radius = 8 if after_rest else 4
            nearby = peaks[(peaks >= frame-radius) & (peaks <= frame+5)]
            if nearby.size:
                # A consonant can have its own weak peak before the vowel.
                # Prefer the better supported attack in the immediate window.
                strength = probabilities[nearby, 0]
                peak = nearby[np.argmax(strength-.02*abs(nearby-frame))]
                confidence = probabilities[peak, 0]
                if confidence < .55 and abs(frame-peak) > 3:
                    continue
                if confidence < .55 or abs(frame-peak) > 4:
                    # Require sustained voicing to trust a weaker attack.
                    core = probabilities[peak+1:max(peak+5, frame+1), 2]
                    if core.size < 3 or core.mean() < .65:
                        continue
                target = peak/50
                if confidence < .55:
                    # A legato pitch change and a weak syllable can overlap.
                    # Keep the measured pitch transition as a second anchor.
                    target = .5*(target+original[i])
                left = original[i-1]+.055 if i else 0
                right = original[i+1]-.055
                if left <= target <= right and (not i or target-times[i-1] >= .055):
                    times[i] = target
                    attacks[i] = True
    if measured is not None:
        measured.extend(times[indices].reshape(-1, 2).tolist())
    raw = np.interp(times, seconds, ticks)
    step = PPQ//8
    fine = np.rint(raw/step)*step
    regular = np.rint(raw/(2*step))*2*step
    # Only prefer the coarser grid when the extra error is small both
    # in seconds and relative to the beat. Never erase a short note or rest.
    extra = (np.abs(np.interp(regular, ticks, seconds)-times)
             -np.abs(np.interp(fine, ticks, seconds)-times))
    error = np.abs(np.interp(regular, ticks, seconds)-times)
    snapped = np.where((extra <= .038) & (error <= .045)
                       & (np.abs(raw-regular) <= .8*step), regular, fine)
    collision = np.diff(snapped) <= 0
    restore = np.r_[collision, False] | np.r_[False, collision]
    snapped[restore] = fine[restore]
    # A real fast note can still fall wholly inside a single rounding bin.
    # Borrow a subdivision from the longer neighbour, keeping shared edges.
    for i, j in indices.reshape(-1, 2):
        if snapped[j] != snapped[i]:
            continue
        if raw[j]-raw[i] < .8*step:
            continue
        left = snapped[i-1] if i else 0
        right = snapped[j+1] if j+1 < len(times) else ticks[-1]
        if snapped[i]-left >= 2*step and (right-snapped[j] < 2*step
                                         or raw[i]+raw[j] <= 2*snapped[i]):
            snapped[i] -= step
        elif right-snapped[j] >= 2*step:
            snapped[j] += step
    if np.any(np.diff(snapped) < 0):
        snapped = fine
    # On slower beats a 32nd can displace a consonant by over 50 ms.
    # Refine only measured attacks, preserving shared edges and short rests.
    for i in np.flatnonzero(attacks):
        closer = round(raw[i]*2/step)*step/2
        error = abs(np.interp(snapped[i], ticks, seconds)-times[i])
        gain = error-abs(np.interp(closer, ticks, seconds)-times[i])
        left = snapped[i-1]+step/2 if i else 0
        if gain > .01 and error > .02 and left <= closer <= snapped[i+1]-step/2:
            snapped[i] = closer
    return snapped[indices].reshape(-1, 2).astype(int)


def quantize(clock, path, levels, scores, edges, probabilities, audio=None, *, performance=False):
    bars = clock["bars"]
    seconds = [t for bar in bars for t in bar["beats"][:-1]]+[bars[-1]["beats"][-1]]
    ticks = np.arange(len(seconds))*clock["pulseTicks"]
    runs = melodic_phrases(path, levels, scores, edges, probabilities, seconds, ticks,
                           fast_syllables=performance)
    if audio is not None:
        check_register(audio, path, scores, runs)
    if probabilities is not None:
        runs = articulated_runs(runs, probabilities)
    bounds = [(a*HOP/RATE, b*HOP/RATE) for a, b, _ in runs]
    measured = []
    quantized = rhythmic_bounds(bounds, seconds, ticks, probabilities, measured=measured)
    reference = max(.002, np.percentile(levels, 95))
    result = []
    for (a, b, key), pair, timing in zip(runs, quantized, measured, strict=True):
        start, end = map(int, pair)
        if b-a < 6 or end <= start:
            continue
        level = min(1., np.mean(levels[a:b])/reference)
        # Reject a faint sustained bleed underneath the attack of a loud phrase.
        if level < .2 and levels[b:b+18].max(initial=0) > 3*level*reference:
            previous = scores[max(0, a-20):a, key-LOW]
            if np.count_nonzero(previous > .6) >= 10:
                continue
        result.append({"tick": start, "ticks": end-start, "midi": key,
                       "velocity": round(45+60*np.sqrt(level))})
        if performance:
            result[-1].update(start=timing[0], end=timing[1])
    return result


def vowel_offset(audio, start, end, key):
    """Measure fractional semitones near an existing note, ignoring unvoiced frames."""
    period = RATE/(440*2**((key-69)/12))
    lags = np.arange(int(.9*period)-1, int(1.1*period)+2)
    half = WINDOW//2
    centers = np.arange(start+2, end-2, max(1, (end-start+127)//128))*HOP
    centers = centers[(centers >= half) & (centers+half <= len(audio))]
    if len(centers) < 6:
        return None
    frames = audio[centers[:, None]+np.arange(-half, half)]
    frames = frames-frames.mean(axis=1, keepdims=True)
    ac = np.fft.irfft(abs(np.fft.rfft(frames, 2048))**2)[:, lags]
    energy = np.cumsum(frames**2, axis=1)
    norm = energy[:, -1-lags]+energy[:, -1:]-energy[:, lags-1]
    corr = 2*ac/np.maximum(norm, 1e-9)
    i, j = np.arange(len(frames)), corr.argmax(axis=1)
    valid = (j > 0) & (j < len(lags)-1) & (corr[i, j] > .65)
    if valid.mean() < .5:
        return None
    i, j = i[valid], j[valid]
    a, b, c = corr[i, j-1], corr[i, j], corr[i, j+1]
    offset = .5*(a-c)/(a+c-2*b)
    return 12*np.log2(period/(lags[j]+offset))


def repeated_pitches(events, index):
    """Vote only from separate phrases with matching neighbours and rhythm."""
    note = events[index]
    for j, other in enumerate(events):
        if abs(other["tick"]-note["tick"]) < 4*PPQ or abs(other["midi"]-note["midi"]) > 2:
            continue
        matches = 0
        for offset in (-2, -1, 1, 2):
            if min(index, j)+offset < 0 or max(index, j)+offset >= len(events):
                continue
            left, right = events[index+offset], events[j+offset]
            error = (left["tick"]-note["tick"])-(right["tick"]-other["tick"])
            if left["midi"] == right["midi"] and abs(error) <= PPQ//4:
                matches += 1
        if matches >= 3:
            yield other["midi"]


def refine_intonation(events, audio, clock, tracks):
    """Repair isolated semitone errors only when the sung pitch supports it."""
    pitches = [n["midi"] % 12 for track in tracks for n in track["notes"]]
    if len(pitches) < 32 or len(set(pitches)) < 6:
        return
    counts = np.bincount(pitches, minlength=12)
    scales = np.array([np.roll([1, 0, 1, 0, 1, 1, 0, 1, 0, 1, 0, 1], i)
                       for i in range(12)])
    fits = scales @ counts
    if fits.max() < .95*len(pitches) or np.count_nonzero(fits == fits.max()) != 1:
        return
    scale = scales[fits.argmax()]
    bars = clock["bars"]
    seconds = [t for bar in bars for t in bar["beats"][:-1]]+[bars[-1]["beats"][-1]]
    ticks = np.arange(len(seconds))*clock["pulseTicks"]
    changes = []
    for i, n in enumerate(events):
        key = n["midi"]
        if scale[key % 12]:
            continue
        bounds = np.interp([n["tick"], n["tick"]+n["ticks"]], ticks, seconds)
        start, end = np.rint(bounds*RATE/HOP).astype(int)
        offsets = vowel_offset(audio, start, end, key)
        if offsets is None:
            continue
        delta = np.median(offsets)
        candidate = key+round(delta)
        if not (.55 <= abs(delta) <= 1.25 and LOW <= candidate <= HIGH
                and scale[candidate % 12] and counts[candidate % 12] >= 3):
            continue
        peers = list(repeated_pitches(events, i))
        if peers:
            if peers.count(candidate)*2 <= len(peers):
                continue
        elif np.mean(abs(offsets-round(delta)) < .5) < .8:
            continue
        changes.append((n, candidate))
    # Keep the evidence independent of the order in which phrases appear.
    for n, candidate in changes:
        n["midi"] = candidate


def guitar_register(events):
    """Place the melody above the rhythm guitar without folding individual notes."""
    start = 0
    for i, note in enumerate(events, 1):
        if i < len(events) and events[i]["tick"]-note["tick"]-note["ticks"] < 2*PPQ:
            continue
        phrase = events[start:i]
        start = i
        # Aim for G4 (first string, third fret), leaving room for high phrases.
        # Weight sustained notes more heavily than short slides.
        if max(n["midi"] for n in phrase)+12 > 84:
            continue
        def cost(shift, notes=phrase):
            return sum(n["ticks"]*abs(n["midi"]+shift-67) for n in notes)
        if cost(12) < cost(0):
            for n in phrase:
                n["midi"] += 12


def attach(score, audio, *, hybrid=False):
    if audio is None or not score["clock"] or abs(len(audio)-RATE*score["duration"]) > 2:
        return
    events = notes(audio, score["clock"], hybrid=hybrid)
    if events:
        if score.get("tracks"):
            refine_intonation(events, audio, score["clock"], score["tracks"])
            guitar_register(events)
        score["vocals"] = events
