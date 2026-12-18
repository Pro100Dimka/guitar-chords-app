"""Track pulse and attacks exclusively on the separated stereo guitar."""
from pathlib import Path

import numpy as np
from scipy.ndimage import maximum_filter1d
from scipy.signal import find_peaks

from guitar_pulse_preview import track
from guitar_strokes import envelope
from observations import pcm, observe, feature_binary


def phase_support(times, ticks, confidence):
    """A local binary or ternary subdivision is evidence, never a trigger."""
    if len(ticks) < 3:
        return np.zeros(len(times))
    i = np.clip(np.searchsorted(ticks, times)-1, 0, len(ticks)-2)
    period = np.diff(ticks)[i]
    offset = (times-ticks[i])/period
    valid = (offset >= 0) & (offset <= 1) & (period < 1.)
    def fit(divisions):
        residual = np.abs(offset - np.round(offset*divisions)/divisions)
        return np.exp(-.5*(residual*period/.026)**2)*valid
    binary, ternary = fit(4), fit(3)
    # Allow changes in the subdivision even at steady tempo.
    diffs = np.r_[0., np.cumsum((ternary-binary)*confidence)]
    left = np.searchsorted(times, times-3)
    right = np.searchsorted(times, times+3)
    return np.where(diffs[right]-diffs[left] > 0, ternary, binary)


def analysis_gain(stereo):
    """One linear gain for both channels; never lift individual quiet sections."""
    if not len(stereo):
        return 1.
    peak = float(np.max(np.abs(stereo)))
    if peak == 0:
        return 1.
    blocks = stereo[:len(stereo)//800*800].reshape(-1, 800, 2)
    if not len(blocks):
        return .98/peak
    typical = np.sqrt(np.quantile(np.mean(blocks**2, axis=(1, 2)), .95))
    return min(.98/peak, .18/max(float(typical), 1e-12))


def adaptive_floor(times, levels):
    """Estimate the lower edge of playing dynamics from candidate attacks."""
    if len(levels) < 4:
        return np.zeros_like(levels)

    def edge(values):
        low, mid, high = np.quantile(values, [.25, .5, .75])
        # Two distinct loudness groups (e.g. quiet echoes after each hit)
        # would otherwise inflate the spread and admit the echoes.
        ordered = np.sort(values)
        gaps = np.diff(ordered)
        j = int(gaps.argmax())
        if (len(values)*.2 <= j+1 <= len(values)*.8
                and gaps[j] > .6*(ordered[-1]-ordered[0])):
            return .5*(ordered[j]+ordered[j+1])
        return mid - 1.5*(high-mid) - .5*(high-low)

    logs = np.log(np.maximum(levels, 1e-10))
    global_edge = edge(logs)
    centers = np.arange(times[0], times[-1]+1, 1.)
    estimates = []
    for center in centers:
        a, b = times.searchsorted([center-4, center+4])
        local = logs[a:b]
        estimates.append(global_edge if len(local) < 8 else .5*(global_edge+edge(local)))
    return np.exp(np.interp(times, centers, estimates))


def residual_ring(x, positions, pre, post, stroke, contrast, *, strict=False):
    """Check if a candidate continues the same decaying spectrum."""
    result = np.zeros(len(positions), dtype=bool)
    plausible = ((post <= 1.25*pre) & (stroke < .1) if strict
                 else (post <= pre) & (stroke < .5))
    possible = np.flatnonzero((positions >= 768) & (positions+768 <= len(x)) & plausible)
    window = np.hanning(768).astype('f')[None, :, None]
    for start in range(0, len(possible), 128):
        ix = possible[start:start+128]
        at = positions[ix, None] + np.arange(768)
        def spectrum(block):
            return np.abs(np.fft.rfft(block*window, axis=1))[:, 3:, :].reshape(len(ix), -1)
        before, after = spectrum(x[at-768]), spectrum(x[at])
        similarity = (before*after).sum(1) / np.maximum(
            np.linalg.norm(before, axis=1)*np.linalg.norm(after, axis=1), 1e-12)
        result[ix] = (similarity > (.95 if strict else .9)) & (contrast[ix] < .8)
    return result


def interrupted_sustain(x, at):
    """Look for an abrupt break in a locally predictable ringing waveform."""
    if at < 1600 or at+640 > len(x):
        return False
    block = x[at-1600:at+640]
    past = block[:1440]
    channel = np.argmax(np.sum(past**2, axis=0))
    y = block[:, channel].astype(float)
    def error(t, lag):
        segment = y[t:t+400]
        prev = y[t-lag:t+400-lag]
        return np.linalg.norm(segment-prev) / max(np.linalg.norm(prev), 1e-10)
    # Estimate a short repeating waveform only from the pre-attack signal.
    prior = y[640:1040]
    if np.linalg.norm(prior) < 1e-9:
        return False
    lags = np.arange(24, 320)
    corr = np.correlate(y[:1040], prior, mode='valid')
    lag = lags[np.argmax(corr[640-lags])]
    return error(1040, lag) < .2 and error(1560, lag) > .25


def tap_gain(level):
    # Preserve the louder accents. Below half amplitude keep the guitar's
    # dynamic range instead of compressing quiet attacks towards the foreground.
    return min(1., level**.7, level * .5**(-.3))


def recurring_attacks(times, ticks, anchors, candidates):
    """Compare surrounding attacks in beat coordinates, excluding the target.

    A matching pattern can confirm a local transient, never create one.
    Compare both sides of the phrase so a change of pattern breaks the match.
    """
    found = np.zeros(len(times), dtype=bool)
    if len(ticks) < 4 or anchors.sum() < 4:
        return found
    beats = np.interp(times, ticks, np.arange(len(ticks)))
    indices = np.clip(np.searchsorted(ticks, times)-1, 0, len(ticks)-2)
    valid = (times >= ticks[0]) & (times <= ticks[-1]) & (np.diff(ticks)[indices] <= 1.05)
    strong = beats[valid & anchors]
    weak = beats[valid & candidates]
    if len(strong) < 4 or len(weak) < 3:
        return found

    def present(seq, targets):
        j = seq.searchsorted(targets)
        return np.minimum(abs(seq[np.maximum(j-1, 0)]-targets),
                          abs(seq[np.minimum(j, len(seq)-1)]-targets)) <= .075

    for i in np.flatnonzero(valid & candidates & ~anchors):
        b = beats[i]
        context = strong[strong.searchsorted(b-1.5):strong.searchsorted(b+1.5)] - b
        if not (np.any(context < -.10) and np.any(context > .10)):
            continue
        # Try different phrase lengths without assuming a time signature.
        offsets = np.arange(2, 13)[:, None] * np.array([-2, -1, 1, 2])
        targets = b + offsets
        matches = present(strong, targets[..., None] + context).mean(axis=-1)
        repeated = present(weak, targets) & (matches >= .75)
        found[i] = np.any(repeated.sum(axis=1) >= 2)
    return found


def foreground_mask(x, positions):
    """Exclude quiet, centered fills bracketed by a louder wide rhythm part."""
    keep = np.ones(len(positions), dtype=bool)
    if len(positions) < 5:
        return keep
    # Measure the body separately from the transient. Stop at the next hit.
    body = np.zeros(len(positions))
    side = np.zeros_like(body)
    peak = np.zeros_like(body)
    for i, (at, end) in enumerate(zip(positions, np.r_[positions[1:], len(x)])):
        chunk = x[at:min(end, at+2560)]
        blocks = chunk[:len(chunk)//640*640].reshape(-1, 640, 2)
        if len(blocks) < 2:
            continue
        power = np.mean(blocks**2, axis=(1, 2))
        body[i] = np.median(power)
        peak[i] = power.max()
        side[i] = np.median(np.mean((blocks[:,:,0]-blocks[:,:,1])**2, axis=1)) / 4
    wide = 2*side > body
    sustained = wide & (peak < 2*body)
    anchors = positions[sustained]
    levels = body[sustained]
    for i in np.flatnonzero(~wide & (body > 0)):
        at = positions[i]
        lo, mid, hi = anchors.searchsorted([at-64000, at, at+64000])
        if mid-lo < 2 or hi-mid < 2:
            continue
        # Use the quieter flank so a new, softer section can establish itself.
        reference = min(np.median(levels[lo:mid]), np.median(levels[mid:hi]))
        if 2*body[i] < reference and peak[i] < reference:
            keep[i] = False
    # A single muted or centered stroke is not a change of part.
    paired = ~keep[1:] & ~keep[:-1] & (np.diff(positions) < 32000)
    return ~(np.r_[paired, False] | np.r_[False, paired])


def pick_bursts(x, positions):
    """Compare short high-frequency peaks to both sides of the attack."""
    ratios = np.zeros(len(positions))
    for i, at in enumerate(positions):
        if at < 1280 or at+1282 > len(x):
            continue
        high = np.diff(x[at-1280:at+1282], n=2, axis=0)
        power = np.mean(high.reshape(20, 128, 2)**2, axis=(1, 2))
        baseline = max(np.median(power[:6]), np.median(power[-6:]))
        ratios[i] = power[7:13].max()/max(baseline, 1e-12)
    return ratios


def steady_series(times, ticks, selected, evidence):
    """Follow locally sustained subdivisions. Never synthesize a missing peak."""
    protected = np.zeros_like(selected)
    timing = times.copy()
    selected = selected.copy()
    if len(ticks) < 4:
        return selected, protected, timing
    original = selected.copy()
    for divisions in (1, 2, 3, 4):
        grid = np.interp(np.arange((len(ticks)-1)*divisions+1)/divisions,
                         np.arange(len(ticks)), ticks)
        if len(grid) < 9:
            continue
        step = np.diff(grid)
        right = np.clip(grid.searchsorted(times), 1, len(grid)-1)
        slot = right - (times-grid[right-1] < grid[right]-times)
        delta = times-grid[slot]
        close = abs(delta) <= np.minimum(.065, .28*step[right-1])
        occupied = np.bincount(slot[original & close], minlength=len(grid)) > 0
        # Count actual consecutive attacks, not merely hits on some beats.
        count = np.convolve(occupied.astype(int), np.ones(9), 'same')
        for s in np.flatnonzero(count >= 7):
            if s < 2 or s+2 >= len(grid):
                continue
            local = step[max(0,s-4):s+4]
            if local.min() < .10 or local.max() > 1.25*local.min():
                continue
            lo, hi = times.searchsorted([grid[s-2], grid[s+2]])
            # A finer pattern or a syncopation takes precedence.
            if np.any(original[lo:hi] & ~close[lo:hi]):
                continue
            choices = np.arange(lo, hi)
            choices = choices[(slot[choices] == s) & close[choices]]
            active = choices[original[choices]]
            if not len(active) and occupied[s-1] and occupied[s+1]:
                active = choices[evidence[choices]]
            if len(active) != 1:
                continue
            j = active[0]
            if protected[j]:
                continue
            left, end = slot.searchsorted([s-4, s+5])
            neighbors = np.arange(left, end)
            neighbors = neighbors[original[neighbors] & close[neighbors]]
            if len(neighbors) < 6:
                continue
            offset = np.average(delta[neighbors], weights=5-abs(slot[neighbors]-s))
            shift = np.clip(grid[s]+offset-times[j], -.04, .04)
            timing[j] = times[j]+shift
            selected[j] = protected[j] = True
    # Limit both shifts to half the free space between neighboring taps.
    indices = np.flatnonzero(selected)
    room = np.maximum(0., np.diff(times[indices])-.08)/2
    if len(indices):
        timing[indices] = times[indices] + np.clip(
            timing[indices]-times[indices], -np.r_[.04,room], np.r_[room,.04])
    return selected, protected, timing


def continuous_picking(times, ticks, candidates, confidence, selected):
    """Lock supported runs to one subdivision, including weak peaks at the edges."""
    locked = np.zeros(len(times), bool)
    timing = times.copy()
    if len(ticks) < 4:
        return locked, timing
    for div in (4, 3, 2):
        grid = np.interp(np.arange((len(ticks)-1)*div+1)/div, np.arange(len(ticks)), ticks)
        step = np.gradient(grid)
        # One candidate per slot, with an explicit break at unsupported slots.
        best = np.full(len(grid), -1)
        for s, center in enumerate(grid):
            if not .1 <= step[s] <= .45:
                continue
            radius = min(.08, .34*step[s])
            left, right = times.searchsorted([center-radius, center+radius])
            ix = np.flatnonzero(candidates[left:right])+left
            if len(ix):
                best[s] = ix[np.argmax(confidence[ix] - abs(times[ix]-center)/radius*.35)]
        edges = np.flatnonzero(np.diff(np.r_[False, best >= 0, False]))
        for lo, hi in edges.reshape(-1, 2):
            ix = best[lo:hi]
            if len(ix) < 9 or selected[ix].mean() < .5 or locked[ix].any():
                continue
            if step[lo:hi].max() > 1.2*step[lo:hi].min():
                continue
            # A real faster figure should not be overwritten by the coarser grid.
            others = np.flatnonzero(selected & (times >= times[ix[0]]) & (times <= times[ix[-1]]))
            extras = np.setdiff1d(others, ix)
            if (len(extras) > len(ix)//5 or locked[extras].any()
                    or np.any(confidence[extras] >= .8)):
                continue
            shift = np.median(times[ix]-grid[lo:hi])
            target = grid[lo:hi]+shift
            if np.max(abs(target-times[ix])) > .1:
                continue
            selected[extras] = False
            selected[ix] = locked[ix] = True
            timing[ix] = target
    return locked, timing


def repeated_entries(x, ticks, times, peaks, events):
    """Compare regularly recurring phrase entries after rests, before dense runs."""
    if len(events) < 3 or len(ticks) < 4:
        return events
    taps = np.array([t for t, _ in events])
    period = np.interp(taps, ticks[:-1], np.diff(ticks))
    starts = np.flatnonzero(np.diff(np.r_[-np.inf, taps]) > 1.5*period)
    result = dict(events)
    for group in zip(starts, starts[1:], starts[2:]):
        anchors = taps[list(group)]
        gaps = np.diff(anchors)
        beat = np.median(period[list(group)])
        if (gaps.min() < 3*beat or gaps.max() > 16*beat
                or np.ptp(gaps) > .15*beat):
            continue
        # Check timbre across two beats, not just spacing between entries.
        blocks = max(1, round(2*beat*16000/960))
        offsets = np.rint(anchors*16000).astype(int)
        if offsets[-1]+blocks*960 > len(x):
            continue
        audio = np.stack([x[a:a+blocks*960] for a in offsets]).reshape(3, blocks, 960, 2)
        spec = abs(np.fft.rfft(audio*np.hanning(960)[None,None,:,None], axis=2))[:,:,:240]
        bands = np.sqrt((spec**2).reshape(3, blocks, 60, 4, 2).sum(axis=(1,3,4)))
        bands /= np.maximum(np.linalg.norm(bands, axis=1, keepdims=True), 1e-10)
        if (bands @ bands.T).min() < .85:
            continue
        # Require two independent votes plus a local acoustic peak on the third.
        radius = min(.10, .22*beat)
        sequences = [taps[(taps>a+radius) & (taps<a+2.25*beat)]-a for a in anchors]
        pending = sorted((dt, i) for i, seq in enumerate(sequences) for dt in seq)
        while pending:
            first = pending[0][0]
            cluster = [(dt,i) for dt,i in pending if dt-first <= radius]
            pending = pending[len(cluster):]
            votes = dict((i,dt) for dt,i in cluster)
            if len(votes) < 2 or len(votes) != len(cluster):
                continue
            center = np.median(list(votes.values()))
            # Repeated entries can share the same delayed spectral maximum.
            # Use a subdivision only if it explains the cluster within a
            # small fraction of a beat. Keep genuinely syncopated attacks.
            rounded = round(center*2/beat)*beat/2
            shift = rounded-center if abs(rounded-center) < .18*beat else 0.
            for i, a in enumerate(anchors):
                target = a+center+shift
                if i in votes:
                    old = taps[np.argmin(abs(taps-(a+votes[i])))]
                    if old not in result or abs(old-target) > radius:
                        continue
                    gain = result[old]
                else:
                    old = None
                    near = np.flatnonzero(abs(times-target) < radius)
                    if not len(near):
                        continue
                    j = near[np.argmin(abs(times[near]-target))]
                    gain = tap_gain(peaks[j])
                if any(abs(t-target) < max(.08, radius) for t in result if t != old):
                    continue
                if old is not None:
                    del result[old]
                result[target] = gain
    return sorted(result.items())


def strum_runs(events, activation, ticks, strength, floor, contrast):
    """Use independent neural peaks when the spectral picker fragments a run."""
    if len(ticks) < 5 or not events:
        return events
    prob = activation[:, :2].max(axis=1)
    peaks = find_peaks(prob, height=.12, distance=8)[0]
    taps = np.array([t for t, _ in events])
    output = dict(events)
    grid = np.interp(np.arange(2*len(ticks)-1)/2, np.arange(len(ticks)), ticks)
    matched = np.full(len(grid), -1)
    for i, center in enumerate(grid):
        step = grid[max(1, i)]-grid[max(1, i)-1]
        if not .14 <= step <= .4:
            continue
        tolerance = min(.06, .25*step)
        lo, hi = peaks.searchsorted(100*np.array([center-tolerance, center+tolerance]))
        if lo == hi:
            continue
        j = peaks[lo:hi][prob[peaks[lo:hi]].argmax()]
        at = round(j*2.5)
        if at >= len(strength):
            continue
        region = slice(max(0, at-12), at+13)
        if strength[region].max() >= floor[at] and contrast[region].max() >= .08:
            matched[i] = j
    edges = np.flatnonzero(np.diff(np.r_[False, matched >= 0, False]))
    for lo, hi in edges.reshape(-1, 2):
        if hi-lo < 8:
            continue
        seq = grid[lo:hi]
        period = np.median(np.diff(seq))
        if np.ptp(np.diff(seq)) > .12*period:
            continue
        hits = matched[lo:hi]
        if np.median(prob[hits]) < .4:
            continue
        start, end = taps.searchsorted([seq[0]-.5*period, seq[-1]+.5*period])
        local = taps[start:end]
        if len(local) < .5*len(seq) or len(local) > 1.25*len(seq):
            continue
        # Do not erase a genuine faster figure, or rewrite an already steady run.
        if np.sum(np.diff(local) < .65*period) > len(seq)/4:
            continue
        if len(local) == len(seq) and np.max(abs(np.diff(local)-period)) < .1*period:
            continue
        offset = np.median(hits*.01-seq)
        for time in local:
            output.pop(time, None)
        for time, j in zip(seq+offset, hits):
            output[float(time)] = float(tap_gain(strength[round(j*2.5)]))
    return sorted(output.items())


def rhythm(x, activation, ticks):
    if not len(x) or not len(activation):
        return []
    levels = envelope(x)
    contrast = .65*levels.max(axis=1) + .35*levels.min(axis=1)
    # 48 ms before and after each possible attack, in stereo power.
    power = np.r_[0., np.cumsum(np.mean(x*x, axis=1), dtype=float)]
    k = np.minimum(np.arange(len(levels))*64, len(x))
    pre = (power[k]-power[np.maximum(0,k-768)])/768
    post = (power[np.minimum(len(x),k+768)]-power[k])/768
    ref = np.quantile(post,.98)
    if ref < 1e-10:
        return []
    rise = np.maximum(0, post-pre)/(post+.025*ref)
    strength = np.sqrt(post/ref)
    attack = contrast + .55*rise*np.minimum(1.,strength)
    strong_peaks = find_peaks(attack, prominence=.16, height=.2, distance=14)[0]
    p = np.union1d(strong_peaks, find_peaks(attack, prominence=.06, height=.16, distance=14)[0])
    strong = np.isin(p, strong_peaks)
    likelihood = maximum_filter1d(activation[:,:2].max(axis=1),9)
    stroke = np.interp(p*.4,np.arange(len(likelihood)),likelihood)
    phase = phase_support(p*.004, ticks, attack[p])
    # Keep convincing off-beat attacks. Reject small changes on a held chord.
    score = attack[p]*(1+.5*stroke) + .13*phase + .12*rise[p]
    # Repeated strums can have little net energy rise when the first
    # chord is still loud. Look for simultaneous mid/side renewal too.
    stereo_attack = levels[p].min(axis=1)
    keep = ((score + .20*np.minimum(strength[p],1.) >= .64)
            | ((stereo_attack >= .25) & (score >= .45)))
    keep &= strong
    if not keep.any():
        return []
    boundary = adaptive_floor(p[keep]*.004, strength[p[keep]])
    floor = np.interp(p, p[keep], boundary)
    renewed = ((post[p] > 1.5*pre[p]) & (contrast[p] > .45)) | (
        (stroke >= .5) & (contrast[p] > .8))
    # Use the phrase estimate even when the last fraction of a second was quiet.
    # A single stroke prediction must not lower the floor to the fading tail.
    boundary = np.where(renewed, floor*.75, floor)
    allowed = strength[p] >= boundary
    allowed &= ~residual_ring(x, k[p], pre[p], post[p], stroke, contrast[p])
    # A pick can interrupt a louder sustain. Check for energy persisting
    # beyond the click so a mute or a cut to silence cannot fill a rest.
    tail = (power[np.minimum(k[p]+1280, len(x))]-power[np.minimum(k[p]+480, len(x))])/800
    plausible = ((contrast[p] >= .30) & (phase >= .65)
                 & (tail > .2*post[p]) & (post[p] > .10*pre[p]))
    # A repeated pick on the same string may briefly reduce level. Require
    # waveform evidence as well as the repeated pattern, never timing alone.
    check = plausible & ~allowed & (post[p] < pre[p]) & (post[p] > .35*pre[p])
    reset = np.zeros_like(allowed)
    for i in np.flatnonzero(check):
        reset[i] = interrupted_sustain(x, k[p[i]])
    repeat = recurring_attacks(p*.004, ticks, keep & allowed, plausible & (allowed | reset))
    allowed |= repeat & reset
    keep |= repeat
    # Picking the same chord can leave its sustained spectrum unchanged.
    # Look for a short treble burst or a run of aligned spectral changes.
    burst = pick_bursts(x, k[p])
    aligned = np.zeros_like(keep)
    if len(ticks) >= 3:
        times = p*.004
        right = np.clip(np.searchsorted(ticks, times), 1, len(ticks)-1)
        nearest = right - (times-ticks[right-1] < ticks[right]-times)
        onbeat = (abs(p*.004-ticks[nearest]) < .03) & (contrast[p] >= .20)
        supported = np.bincount(nearest[onbeat], minlength=len(ticks)) > 0
        runs = supported[:-2] & supported[1:-1] & supported[2:]
        aligned = onbeat & (np.r_[runs,False,False] | np.r_[False,runs,False]
                            | np.r_[False,False,runs])[nearest]
    confirmed = ((burst > 2) & (stereo_attack >= .25) & (stroke >= .2))
    recovered = (aligned & ((burst > 1.5) | (stroke >= .3) | (contrast[p] >= .3))
                 | confirmed)
    recovered &= strength[p] >= np.where(confirmed, .75*floor, floor)
    allowed |= recovered
    keep |= recovered
    ring = residual_ring(x, k[p], pre[p], post[p], stroke, contrast[p], strict=True)
    # A repeated pick can restart the waveform without changing its spectrum.
    ring &= ~(repeat & reset)
    keep &= strong & ~ring
    chosen = np.zeros_like(keep)
    blocked = np.zeros(len(levels), dtype=bool)
    for j in np.argsort(-score):
        if keep[j] and allowed[j] and not blocked[p[j]]:
            chosen[j] = True
            blocked[max(0,p[j]-19):p[j]+20] = True
    evidence = ((strength[p] >= floor) & (contrast[p] >= .20)
                & ((stroke >= .2) | (burst >= 1.3) | (contrast[p] >= .30)) & ~blocked[p])
    chosen, protected, timing = steady_series(p*.004, ticks, chosen, evidence & strong & ~ring)
    series_floor = np.where((contrast[p] >= .8) & (score >= 1), .75*floor, floor)
    candidates = (~ring & (strength[p] >= series_floor)
                  & ((contrast[p] >= .16) | ((stroke >= .3) & (rise[p] > .15))))
    locked, aligned_times = continuous_picking(p*.004, ticks, candidates, score, chosen)
    protected |= locked
    timing[locked] = aligned_times[locked]
    hits = np.flatnonzero(chosen)
    audible = foreground_mask(x, k[p[hits]]) | protected[hits]
    events = [(float(timing[j]), float(tap_gain(strength[p[j]])))
              for j in hits[audible]]
    weak = find_peaks(attack, height=.12, prominence=.06, distance=14)[0]
    loud = strength[weak] >= np.interp(weak, p, floor)
    weak = weak[loud & (contrast[weak] >= .12) & ~np.isin(weak, p[ring])]
    events = repeated_entries(x, ticks, weak*.004, strength[weak], events)
    return strum_runs(events, activation, ticks, strength, np.interp(k/64, p, floor), contrast)


def analyze_guitar(guitar):
    from concurrent.futures import ThreadPoolExecutor
    import torch
    import strum_detector

    audio, stereo = pcm(guitar, keep_stereo=True)
    gain = analysis_gain(stereo)
    audio = audio * gain
    stereo = stereo * gain
    def guitar_pulse():
        return track(observe(feature_binary(), 'beat', audio))

    with ThreadPoolExecutor(max_workers=1) as pool:
        ticks = pool.submit(guitar_pulse)
        detect = strum_detector.detector(
            Path.home()/'.cache/freetune-stems/pc-ensemble-v1/strum.ckpt',
            'cuda' if torch.cuda.is_available() else 'cpu', chords=False)
        strokes = detect(audio)
        return rhythm(stereo, strokes, ticks.result()), len(stereo)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('guitar', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--preview', action='store_true')
    args = parser.parse_args()
    events, samples = analyze_guitar(args.guitar)
    if args.preview:
        from rhythm_only import preview
        preview(args.guitar, args.output, events, samples)
        print(len(events), 'ударов', flush=True)
    else:
        from guitar_taps import render
        render(args.guitar, args.output, events=events)
