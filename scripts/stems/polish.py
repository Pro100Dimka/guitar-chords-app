"""Stereo-linked transient and late-field suppression before guitar separation."""
from cleanup import inverse_fft, ordered_blocks, overlap_frames, windowed_fft
import numpy as np
from reflections import suppress

SIZE, HOP = 2048, 512
WINDOW = np.hanning(SIZE+1)[:-1].astype('f')
FREQ = np.fft.rfftfreq(SIZE, 1/44100).astype('f')
EPS = 1e-14


def declick(x):
    # Repair isolated one-sample discontinuities only. A genuine pluck
    # should have support on both sides in the local derivative.
    out = None
    count = 0
    for start in range(1, len(x)-1, 131072):
        stop = min(start+131072, len(x)-1)
        seg = x[start-1:stop+1]
        delta = np.diff(seg, axis=0)
        change = np.maximum(abs(delta[:, 0]), abs(delta[:, 1]))
        floor = np.sqrt(np.mean(change**2))
        idx = np.flatnonzero(np.minimum(change[1:], change[:-1]) > max(5*floor, .0001))+start
        idx = idx[(idx >= 9) & (idx+9 < len(x))]
        if not len(idx):
            continue
        d = np.diff(x[idx[:, None]+np.arange(-9, 10)], axis=1)
        adjacent = np.max(abs(d[:, [*range(8), *range(10, 18)]]), axis=(1, 2))
        jump = np.max(abs(d[:, 8]-d[:, 9]), axis=1)
        gap = np.max(abs(d[:, 8]+d[:, 9]), axis=1)
        idx = idx[(jump > 12*adjacent) & (gap < .15*jump)]
        if len(idx):
            if out is None:
                out = x.copy()
            out[idx] = .5*(x[idx-1]+x[idx+1])
            count += len(idx)
    return (x if out is None else out), count


def rattle_loss(power):
    """Find groups of short, unrelated upper resonances between plucks."""
    p = power[6:-6]
    loss = np.zeros_like(p)
    # Both sides must return to a low floor within ~70 ms. A sustained
    # string or a continuous amp tone is not a mechanical transient.
    floor = np.maximum(power[:-12], power[12:])
    band = p[:, 145:480]
    peaks = ((band > p[:, 144:479]) & (band >= p[:, 146:481]) &
             (band > 3*(p[:, 143:478]+p[:, 147:482])) &
             (band > .035*band.max(1, keepdims=True)) &
             (band > 30*floor[:, 145:480]+EPS))
    # Protect new lower partials, including quiet strings picked over a
    # sustained chord. Compare each band with its own recent background.
    lower = power[:, 3:100]
    baseline = np.minimum(lower[3:-9], lower[:-12])
    sustained = np.minimum(lower[9:-3], lower[12:])
    narrow = np.ones_like(sustained, dtype=bool)
    narrow[:, 1:] &= sustained[:, 1:] >= sustained[:, :-1]
    narrow[:, :-1] &= sustained[:, :-1] >= sustained[:, 1:]
    attack = (narrow & (sustained > 4*baseline+EPS) &
              (sustained > .00001*sustained.sum(1, keepdims=True))).any(1)
    bed = np.minimum(lower[:-12], lower[12:]).max(1) > .1*band.max(1)
    # A diffuse scrape occupies many bins without a few partials
    # dominating its energy. Spare narrow peaks and their neighbours.
    eligible = ~attack & bed
    background = floor[:, 145:480]
    excess = np.maximum(0, band-12*background)
    spread = excess.sum(1)**2 > 32*(excess**2).sum(1)+EPS
    broad = np.flatnonzero(eligible & spread)
    if len(broad):
        b = band[broad]
        tonal = b > 3*(p[broad, 143:478]+p[broad, 147:482])
        protect = tonal.copy()
        protect[:, 1:] |= tonal[:, :-1]
        protect[:, :-1] |= tonal[:, 1:]
        loss[broad, 145:480] = .55*excess[broad]/(b+EPS)*(~protect)
    frames = np.flatnonzero((peaks.sum(1) >= 3) & eligible & ~spread)
    if not len(frames):
        return loss
    i, f = np.nonzero(peaks[frames])
    i = frames[i]
    f += 145
    # An upper partial supported by a lower tone at an integer frequency
    # ratio belongs to the string. Round to the nearest FFT bin.
    sub = np.rint(f[:, None]/np.arange(2, 9)).astype(int)
    fundamental = p[i[:, None], sub]
    aligned = ((fundamental > p[i[:, None], sub-1]) &
               (fundamental >= p[i[:, None], sub+1]))
    growing = fundamental > 2*power[i[:, None], sub]
    free = ~(aligned & growing & (fundamental > .12*p[i, f, None])).any(1)
    # Protect equally spaced upper harmonics even if the fundamental
    # is masked. The outer two peaks can each round by half a bin.
    regular = ((i[2:] == i[:-2]) & (abs(f[2:]+f[:-2]-2*f[1:-1]) <= 2))
    groups = np.bincount(i[free], minlength=len(p))
    groups[i[1:-1][regular]] = 0
    keep = free & (groups[i] >= 3)
    i, f = i[keep], f[keep]
    for k in (-1, 0, 1):
        j = f+k
        loss[i, j] = .65*np.clip(1-20*floor[i, j]/(p[i, j]+EPS), 0, 1)
    return loss


def mask(z):
    # The resonance detector needs six frames on each side. The other
    # masks only use three future frames.
    power = (z.real**2+z.imag**2).sum(1)
    rattle = rattle_loss(power)
    power, z = power[:-3], z[:-3]
    p = power[6:-3]
    prev = power[4:-5]
    ahead = power[9:]
    old = np.maximum(power[:-9], power[2:-7])
    persistence = np.minimum(1, (prev+ahead)/(p+EPS))
    # New narrowband energy that continues for ~35 ms is protected
    # independently of absolute level, including in quiet passages.
    rise = (p > 1.7*prev) & (ahead > .07*p)
    new = np.sum(np.where(rise, p, 0)[:, 3:160], axis=1, keepdims=True)
    struck = new > .12*np.sum(p[:, 3:160], axis=1, keepdims=True)
    # Wideband or moving friction energy. Keep more of the initial
    # pick sound when there is simultaneous tonal support.
    ephemeral = np.clip(1-2*persistence, 0, 1)
    high = np.clip((FREQ-1600)/2800, 0, 1)
    low = np.clip((145-FREQ)/80, 0, 1)
    # Reject stationary beds. Friction has a moving high-frequency peak
    # or a broad burst, while stable harmonics persist at the same bin.
    burst = np.sum(p[:, 90:], axis=1, keepdims=True) > 1.8*np.sum(
        (prev+ahead)[:, 90:]*.5, axis=1, keepdims=True)
    sweep = p > .15*p[:, 90:].max(1, keepdims=True)
    noise = ephemeral*np.maximum(high*np.where(burst, .72, .55).astype('f')*(burst | sweep), low*.52)
    # Late reflections are weaker than their earlier energy and tend
    # to change stereo direction. Compare complex channel vectors,
    # so a stable hard-panned sustained string is not treated as room.
    l, r = z[6:-3, 0], z[6:-3, 1]
    a, b = z[4:-5, 0], z[4:-5, 1]
    diffuse = np.minimum(1, abs(l*b-r*a)**2/(p*prev+EPS))
    decay = np.clip(1-2*p/(old+EPS), 0, 1)
    late = decay*.38*diffuse
    # A fresh attack can dominate the neighboring frames of the same
    # window. Limit processing around it, including for soft attacks.
    level = power[:, 3:160].sum(1)
    # Look for energy emerging in a few narrow bands under an existing
    # chord. Total level can stay flat while a new string starts.
    band = power[:, 3:160]
    fresh = np.maximum(0, band[2:]-3*band[:-2]).sum(1)
    attack = (level[2:] > 1.5*level[:-2]) | (fresh > .03*level[2:])
    near = np.lib.stride_tricks.sliding_window_view(attack, 8).any(1)
    late[near] = 0
    # Keep the new peak, but slightly duck an older, falling band if a
    # different band is being struck. Do not gate the ringing string.
    masked = p < .03*np.max(p, axis=1, keepdims=True)
    # Require a sustained decay over multiple frames. A single spectral
    # dip also occurs at the very beginning of a quiet overlapping pick.
    late += decay*.18*struck*masked*(old > prev)*(prev > p)*(ahead < .5*p)
    noise[near, :75] = 0
    # A pick can hit at exactly the same instant as the musical attack.
    # Keep emerging partials protected below, while attenuating the
    # non-persistent upper burst rather than restoring it wholesale.
    noise[near] *= np.where(burst[near], .72, .35).astype('f')
    # Require a short burst across many occupied bins. A new string
    # continuing after the burst vetoes stronger processing even if
    # the pick noise initially dominates it.
    before = power[3:-6]
    upper = p[:, 90:420]
    transient = (upper > .02*upper.max(1, keepdims=True)) & (
        upper > 8*(before[:, 90:420]+ahead[:, 90:420]))
    future = ahead[:, 3:160]
    prior = np.minimum(before[:, 3:160], power[:-9, 3:160])
    emerging = (future > 4*prior) & (
        future > .005*future.sum(1, keepdims=True))
    isolated = (transient.sum(1) > 100) & ~emerging.any(1)
    if isolated.any():
        short = np.clip(1-4*(before[isolated]+ahead[isolated])/(p[isolated]+EPS), 0, 1)
        noise[isolated] = np.maximum(noise[isolated], .8*short*high)
    loss = np.maximum(noise, late).astype('f')
    loss[rise] = 0
    # Smooth the shared mask over neighboring bins, preserving L/R phase.
    loss[:, 1:-1] = .25*loss[:, :-2]+.5*loss[:, 1:-1]+.25*loss[:, 2:]
    loss[rise] = 0
    return np.maximum(loss, rattle), isolated, int(rattle.any(1).sum())


def _guard(result, source, bursts):
    """Keep each stereo interval intact while bounding scratch space."""
    def block_gain(result, source, bursts):
        def energy(y):
            end = len(y)//HOP*HOP
            values = (y[:end].reshape(-1, HOP*2)**2).sum(1)
            return np.r_[values, np.sum(y[end:]**2)] if end < len(y) else values

        change = energy(result-source)
        limit = .0225*energy(source)
        limit[bursts] *= 9  # 45% RMS only at isolated burst centers
        amount = np.minimum(1, np.sqrt((limit+EPS)/(change+EPS)))
        # Existing clipped samples must not veto a whole recording. Revert
        # only the affected block, with a shared ramp on both channels.
        peaks = np.flatnonzero(abs(result) > 1-2**-23)
        # Flat indices include both interleaved channels.
        amount[peaks//(2*HOP)] = 0
        return amount, change

    amounts, changes = zip(*(
        block_gain(result[i*HOP:(i+128)*HOP], source[i*HOP:(i+128)*HOP], bursts[i:i+128])
        for i in range(0, len(bursts), 128)
    ))
    return np.concatenate(amounts), np.concatenate(changes)


def polish(x, report):
    if len(x) < 2*SIZE or not np.any(x):
        return x
    source, clicks = declick(x)
    # Stationary broadband material has no reliable tonal context.
    probe = source[:len(x)//SIZE*SIZE].reshape(-1, SIZE, 2)
    probe = probe[::max(1, len(probe)//64)]
    power = abs(np.fft.rfft(probe*WINDOW[None, :, None], axis=1))**2
    if not clicks and np.all(power.max(1) < .02*power.sum(1)):
        return x
    direct = suppress(source, report)
    result = direct.copy()
    # Synthesize only the rejected energy. The unmodified signal, including
    # both boundaries, then passes through bit-for-bit where the mask is zero.
    def filter_block(first):
        count = min(96, (len(x)-first+HOP-1)//HOP)
        lo = first-6*HOP
        hi = first+(count+5)*HOP+SIZE
        block = np.pad(direct[max(0, lo):hi], ((max(0,-lo), max(0,hi-len(x))), (0,0)))
        frames = np.lib.stride_tricks.sliding_window_view(block, SIZE, axis=0)[::HOP]
        z = windowed_fft(frames, WINDOW)
        loss, isolated, rattles = mask(z)
        rejected = inverse_fft(z[6:-6]*loss[:, None])*WINDOW/1.5
        return first, rejected, isolated, rattles

    starts = range(-3*HOP, len(x), 96*HOP)
    bursts = np.zeros((len(x)+HOP-1)//HOP, bool)
    rattle_frames = 0
    for first, rejected, isolated, rattles in ordered_blocks(filter_block, starts):
        rattle_frames += rattles
        overlap_frames(result, rejected.transpose(0, 2, 1), first, HOP)
        if direct is source:
            centers = first//HOP+np.flatnonzero(isolated)+2
            for offset in (-1, 0):
                idx = centers+offset
                bursts[idx[(idx >= 0) & (idx < len(bursts))]] = True
    # Local guard in every 12 ms interval, without a loudness threshold.
    # Blend back continuously where the candidate removes too much.
    amount, change = _guard(result, source, bursts)
    protected = int(np.sum(amount < 1))
    if protected:
        neighbors = np.minimum(amount, np.r_[amount[1:], amount[-1]])
        edges = np.r_[amount[0], neighbors]
        fade = np.linspace(0, 1, HOP, endpoint=False, dtype='f')
        for i in np.flatnonzero((edges[:-1] < 1) | (edges[1:] < 1)):
            s = slice(i*HOP, (i+1)*HOP)
            w = edges[i]+fade*(edges[i+1]-edges[i])
            result[s] = source[s]+w[:len(result[s]), None]*(result[s]-source[s])
    report["mechanical"] = dict(clicks=clicks, protected_frames=protected,
                                burst_frames=int(bursts.sum()), rattle_frames=rattle_frames)
    if direct is not source:
        # Attack protection relative to the *local* dry input of the room
        # filter. No absolute threshold: a soft pluck may follow a loud chord.
        from cleanup import flux
        before, after = flux(source, stereo=True), flux(result, stereo=True)
        # An increased neighboring transient can bury a soft pluck even
        # when its absolute flux is barely changed. Preserve peak contrast.
        def prominence(values):
            return values[1:-1]-np.maximum(values[:-2], values[2:])

        contrast = prominence(before)
        weakened = ((after[1:-1] < .88*before[1:-1]) |
                    (prominence(after) < .65*contrast))
        restore = np.flatnonzero(((contrast > 0) & weakened).any(1))+1
        report["reflections"]["restored_attacks"] = len(restore)
        for k in restore:
            lo, hi = max(0, k-1)*1024, min(len(x), (k+4)*1024)
            i = np.arange(lo, hi)
            gain = np.clip(np.minimum(i-lo, hi-i)/1024, 0, 1).astype('f')
            result[lo:hi] += gain[:, None]*(source[lo:hi]-result[lo:hi])
    if not np.isfinite(result).all() or result.min() < -1 or result.max() > 1-2**-23:
        return x
    return result if clicks or change.sum() > EPS else x
