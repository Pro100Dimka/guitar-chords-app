"""Monophonic singing melody from the existing mono 16 kHz vocal stem."""
import numpy as np

from pulse import PPQ

RATE = 16000
HOP = RATE // 100
WINDOW = 800
LOW, HIGH = 36, 84  # C2 to C6


def evidence(audio):
    frames = np.lib.stride_tricks.sliding_window_view(
        np.pad(audio, WINDOW//2), WINDOW)[::HOP]
    levels = np.empty(len(frames))
    scores = np.zeros((len(frames), HIGH-LOW+1), dtype="f")
    # Normalized autocorrelation, using only the overlapping samples at each lag.
    lags = np.arange(247)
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
    return levels, scores


def melody(levels, scores):
    # Global path through semitone bins and silence. Switching cost discourages
    # short excursions during vibrato without simply rounding every frame.
    floor = max(.002, .035*np.percentile(levels, 95))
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
    weights = np.maximum(scores-.49, -.38)
    weights -= .17*((total[:, None] > 25) & (distance >= 9) & (scores < .94))
    weights[levels < floor] = -.5
    weights = np.column_stack((weights, np.zeros(len(weights))))
    silence = weights.shape[1]-1
    state = np.zeros(silence+1)
    back = np.empty(weights.shape, dtype=np.int16)
    keys = np.arange(silence+1)
    for i, row in enumerate(weights):
        best = state.argmax()
        cost = state[best]-1.2
        back[i] = np.where(state >= cost, keys, best)
        state = np.maximum(state, cost)+row
    path = np.empty(len(weights), dtype=int)
    k = state.argmax()
    for i in reversed(range(len(path))):
        path[i] = 0 if k == silence else k+LOW
        k = back[i, k]
    # Only revisit a short excursion if both neighbours agree on the register
    # and the alternative period has support in the same audio frames.
    edges = np.r_[0, np.flatnonzero(np.diff(path))+1, len(path)]
    for a, b in zip(edges, edges[1:]):
        if not path[a] or b-a > 20:
            continue
        before = path[max(0, a-35):a]
        after = path[b:b+35]
        if not before.any() or not after.any():
            continue
        left, right = before[before > 0][-1], after[after > 0][0]
        if abs(left-right) > 5 or min(abs(path[a]-left), abs(path[a]-right)) < 9:
            continue
        alternate = path[a]+(12 if path[a] < left else -12)
        if LOW <= alternate <= HIGH and abs(alternate-(left+right)/2) <= 6:
            support = scores[a:b, alternate-LOW]
            if np.median(support) > .54:
                path[a:b] = alternate
    return path


def notes(audio, clock):
    levels, scores = evidence(audio)
    path = melody(levels, scores)
    bars = clock["bars"]
    seconds = [t for bar in bars for t in bar["beats"][:-1]]+[bars[-1]["beats"][-1]]
    ticks = np.arange(len(seconds))*clock["pulseTicks"]
    step = PPQ//4
    edges = np.r_[0, np.flatnonzero(np.diff(path))+1, len(path)]
    quantized = np.rint(np.interp(edges*HOP/RATE, seconds, ticks)/step).astype(int)*step
    reference = max(.002, np.percentile(levels, 95))
    result = []
    for i, (a, b) in enumerate(zip(edges, edges[1:])):
        start, end = map(int, quantized[i:i+2])
        if not path[a] or b-a < 7 or end <= start:
            continue
        level = min(1., np.mean(levels[a:b])/reference)
        result.append(dict(tick=start, ticks=end-start, midi=int(path[a]),
                           velocity=round(45+60*np.sqrt(level))))
    return result


def attach(score, audio):
    if audio is None or not score["clock"] or abs(len(audio)-RATE*score["duration"]) > 2:
        return
    events = notes(audio, score["clock"])
    if events:
        score["vocals"] = events
