"""Shared 50 Hz acoustic clock. Beat times remain independent of notation."""
import math

import numpy as np

HZ = 50
PPQ = 480


def scaled(a):
    return np.clip(a / max(1e-7, np.quantile(a, .975)), 0, 2)


def accents(audio, count):
    # Independent low/upper energy changes on the same clock as Beat This.
    n = min(count, len(audio)//320)
    out = np.zeros(count)
    if n:
        frames = audio[:n*320].reshape(n, 320)
        rms = np.sqrt((frames**2).mean(1)) + .6*np.sqrt((np.diff(frames)**2).mean(1))
        out[:n] = np.maximum(0, np.diff(np.log(rms+.0002), prepend=-9))
    return scaled(out)


def evidence(logits, mix, drums, bass, guitars):
    beat, down = [scaled(np.logaddexp(0, col)) for col in logits.T]
    def env(x):
        return accents(x, len(beat)) if x is not None else np.zeros_like(beat)
    d, b = env(drums), env(bass)
    g = np.maximum.reduce([env(x) for x in guitars])
    return beat, down, .18*env(mix)+.38*d+.24*b+.2*g, .55*b+.45*d


def periodicity(x):
    size = 1 << (2*len(x)-1).bit_length()
    corr = np.fft.irfft(abs(np.fft.rfft(x-x.mean(), size))**2)[:165]
    corr = np.pad(corr, (0, 165-len(corr)))
    corr = np.convolve(corr, [.2, .6, .2], 'same')
    lags = np.arange(13, 55)
    values = (corr[lags]+.38*corr[2*lags]+.15*corr[3*lags])/max(corr[0], 1e-9)
    return lags, values


def path(signal, base, reference):
    # Local autocorrelations guide tempo changes. Viterbi tracks phase,
    # allowing missed accents without restarting at the first guitar note.
    n = len(signal)
    intervals = np.arange(max(9, int(base*.56)), min(102, int(base*1.65)+1))
    periods = []
    centers = range(0, n+250, 250)
    for center in centers:
        lags, corr = periodicity(reference[max(0, center-400):center+400])
        preferred = lags[np.argmax(corr-.45*np.log2(lags/base)**2)]
        preferred *= 2.**round(np.log2(base/preferred))
        periods.append(preferred if .7*base < preferred < 1.4*base else base)
    target = np.interp(np.arange(n), centers, periods)
    cost = 10*np.log(intervals[None, :]/target[:, None])**2
    values = np.zeros(n+intervals[-1])
    prev = np.zeros(n, dtype=int)
    # No state can depend on a predecessor nearer than the shortest lag.
    # Evaluate those independent rows together, preserving argmax tie order.
    width = int(intervals[0])
    rows = np.arange(width)
    offsets = rows[:, None] - intervals
    continuity = .02
    for i in range(0, n, width):
        size = min(width, n-i)
        scores = values[i+offsets[:size]] - cost[i:i+size]
        best = scores.argmax(axis=1)
        prev[i:i+size] = i+rows[:size]-intervals[best]
        values[i:i+size] = signal[i:i+size]+np.maximum(0., scores[rows[:size], best])+continuity
    end = max(0, n-round(base))
    # If the preceding beat can already end the path, require evidence
    # beyond the continuity bonus to extend it into the final frame.
    i = end+np.argmax(values[end:n] - continuity*(prev[end:n] >= end))
    indices = []
    while i >= 0:
        indices.append(i)
        i = prev[i]
    return np.array(indices[::-1], dtype=int)


def close_values(x, ticks):
    return np.maximum.reduce([x[np.clip(ticks+k, 0, len(x)-1)] for k in (-1, 0, 1)])


def clock(features, seconds, first, notes=(), *, max_bpm=None):
    beat, down, novelty, bass = features
    plucks = np.zeros(len(beat))
    for note in notes:
        i = min(len(beat)-1, round(HZ*note["start"]))
        plucks[i] = max(plucks[i], note["strength"])
    attacks = np.convolve(novelty+.6*plucks, [.25, .5, .25], 'same')
    signal = beat+.52*attacks
    lags, corr = periodicity(signal)
    base = float(lags[np.argmax(corr)])
    if corr.max() < .05 or len(beat) < 80:
        return None
    options = []
    for factor in (.5, 1., 2.):
        period = base/factor
        if not 10 <= period <= 100:
            continue
        indices = path(signal, period, signal)
        if len(indices) < 4:
            continue
        accent = close_values(down+.22*bass+.12*plucks, indices)
        # Coverage discourages half-time skipping. Precision discourages
        # inserting unsupported beats between every two genuine beats.
        support = close_values(beat, indices)
        coverage = np.zeros(len(beat))
        coverage[indices] = 1
        coverage = np.convolve(coverage, np.ones(5), 'same')
        recall = (coverage*beat).sum()/(beat.sum()+1e-8)
        pulse = support.mean()+1.35*recall+.3*close_values(attacks, indices).mean()
        for length in (2, 3, 4, 5, 6, 7):
            if len(indices) < length*2:
                continue
            for phase in range(length):
                strong = np.arange(len(indices)) % length == phase
                contrast = accent[strong].mean()-accent[~strong].mean()
                share = accent[strong].sum()/(accent.sum()+1e-8)
                meter = contrast+.55*(share-1/length)
                # A strong and a weaker downbeat alternating consistently
                # form a higher-level phrase (e.g. 4/4 against 2/4).
                if length in (4, 6) and len(indices) >= length*5:
                    other = accent[np.arange(len(indices)) % length == (phase+length//2)%length]
                    if other.mean() > .35*accent[strong].mean():
                        meter += 1.6*max(0., accent[strong].mean()-other.mean())
                options.append((float(pulse+.48*meter), float(meter), length, phase,
                                indices, factor))
    if len(options) < 2:
        return None
    options.sort(key=lambda row: -row[0])
    score, meter, length, phase, indices, factor = options[0]
    beats = indices/HZ
    # Infer compound subdivision only from offbeat acoustic evidence.
    def subdivision(parts):
        at = np.concatenate([indices[:-1]+np.rint(np.diff(indices)*k/parts).astype(int)
                             for k in range(1, parts)])
        return close_values(novelty+plucks, at).mean()
    compound = length in (2, 3, 4) and subdivision(3) > 1.45*subdivision(2)+.05
    step = np.median(np.diff(beats))
    # Remove unsupported leading silence without rephasing the first bar.
    skip = max(0, np.searchsorted(beats, first+.035, side="right")-1)
    if skip and skip < len(beats)-1:
        beats = beats[skip:]
        phase = int((phase-skip) % length)
    while beats[0] > first+.035:
        beats = np.r_[beats[0]-step, beats]
        phase = (phase+1) % length
    while beats[-1] < seconds:
        # Rounding a projected boundary just below EOF must not add a bar.
        if math.isclose(beats[-1], seconds):
            beats[-1] = seconds
            break
        beats = np.r_[beats, beats[-1]+np.median(np.diff(beats[-5:]))]
    # Report tempo per measure while retaining the measured beat times.
    measures = []
    i = 0
    while i < len(beats)-1:
        count = phase if i == 0 and phase else length
        end = i+count
        while end >= len(beats):
            beats = np.r_[beats, beats[-1]+np.median(np.diff(beats[-5:]))]
        measures.append((i, count, beats[i:end+1]))
        i = end

    def tempos(unit):
        rates = [round(60*count*unit/PPQ/(times[-1]-times[0])) for _, count, times in measures]
        return rates, round(float(np.median(rates)))

    unit = PPQ*3//2 if compound else PPQ
    rates, bpm = tempos(unit)
    # The same three subdivisions can be written as eighth-note triplets
    # when dotted-quarter pulses exceed the editor's quarter-note BPM range.
    if compound and max_bpm is not None and bpm > max_bpm:
        compound = False
        unit = PPQ
        rates, bpm = tempos(unit)
    num, den = (length*3, 8) if compound else (length, 4)
    bars = [dict(number=j+1, tick=start*unit, ticks=count*unit, beats=times.tolist(),
                 bpm=rates[j], pickup=count < length)
            for j, (start, count, times) in enumerate(measures)]
    return dict(bpm=bpm, meter=[num, den], pulseTicks=unit, bars=bars,
                meterContrast=meter, margin=score-options[1][0],
                alternatives=[dict(factor=f, score=round(v, 4),
                                   bpm=round(3000/np.median(np.diff(seq))))
                              for f in sorted({r[-1] for r in options})
                              for v, _, _, _, seq, _ in [next(r for r in options if r[-1] == f)]])
