"""Monophonic singing melody from the existing mono 16 kHz vocal stem."""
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
    for a, b in zip(edges, edges[1:]):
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


def notes(audio, clock):
    levels, scores = evidence(audio)
    path = melody(levels, scores)
    bars = clock["bars"]
    seconds = [t for bar in bars for t in bar["beats"][:-1]]+[bars[-1]["beats"][-1]]
    ticks = np.arange(len(seconds))*clock["pulseTicks"]
    step = PPQ//8
    edges = syllable_edges(path, levels)
    quantized = np.rint(np.interp(edges*HOP/RATE, seconds, ticks)/step).astype(int)*step
    reference = max(.002, np.percentile(levels, 95))
    result = []
    for i, (a, b) in enumerate(zip(edges, edges[1:])):
        start, end = map(int, quantized[i:i+2])
        if not path[a] or b-a < 6 or end <= start:
            continue
        level = min(1., np.mean(levels[a:b])/reference)
        # Reject a faint sustained bleed underneath the attack of a loud phrase.
        if level < .2 and levels[b:b+18].max(initial=0) > 3*level*reference:
            previous = scores[max(0, a-20):a, path[a]-LOW]
            if np.count_nonzero(previous > .6) >= 10:
                continue
        result.append(dict(tick=start, ticks=end-start, midi=int(path[a]),
                           velocity=round(45+60*np.sqrt(level))))
    return result


def attach(score, audio):
    if audio is None or not score["clock"] or abs(len(audio)-RATE*score["duration"]) > 2:
        return
    events = notes(audio, score["clock"])
    if events:
        score["vocals"] = events
