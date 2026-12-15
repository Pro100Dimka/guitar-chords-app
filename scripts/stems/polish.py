"""Stereo-linked transient and late-field suppression before guitar separation."""
from concurrent.futures import ThreadPoolExecutor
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
        change = np.max(abs(delta), axis=1)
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


def mask(z):
    # Six past frames and three future frames are context only.
    power = (z.real**2+z.imag**2).sum(1)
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
    loss = np.maximum(noise, late).astype('f')
    loss[rise] = 0
    # Smooth the shared mask over neighboring bins, preserving L/R phase.
    loss[:, 1:-1] = .25*loss[:, :-2]+.5*loss[:, 1:-1]+.25*loss[:, 2:]
    loss[rise] = 0
    return loss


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
        hi = first+(count+2)*HOP+SIZE
        block = np.pad(direct[max(0, lo):hi], ((max(0,-lo), max(0,hi-len(x))), (0,0)))
        frames = np.lib.stride_tricks.sliding_window_view(block, SIZE, axis=0)[::HOP]
        z = np.fft.rfft(frames*WINDOW, axis=-1)
        loss = mask(z)
        rejected = np.fft.irfft(z[6:-3]*loss[:, None], axis=-1)*WINDOW/1.5
        return first, rejected

    starts = range(-3*HOP, len(x), 96*HOP)
    with ThreadPoolExecutor(3) as pool:
        for batch in range(0, len(starts), 6):
            for first, rejected in pool.map(filter_block, starts[batch:batch+6]):
                for j, frame in enumerate(rejected):
                    start = first+j*HOP
                    left, right = max(0, start), min(len(x), start+SIZE)
                    result[left:right] -= frame[:, left-start:right-start].T
    # Local guard in every 12 ms interval, without a loudness threshold.
    # Blend back continuously where the candidate removes too much.
    end = len(x)//HOP*HOP
    def energy(y):
        values = (y[:end].reshape(-1, HOP*2)**2).sum(1)
        return np.r_[values, np.sum(y[end:]**2)] if end < len(y) else values
    change = energy(result-source)
    limit = .0225*energy(source)
    amount = np.minimum(1, np.sqrt((limit+EPS)/(change+EPS)))
    # Existing clipped samples must not veto a whole recording. Revert
    # only the affected block, with a shared ramp on both channels.
    peaks = np.flatnonzero(np.max(abs(result), axis=1) > 1-2**-23)
    amount[peaks//HOP] = 0
    protected = int(np.sum(amount < 1))
    if protected:
        neighbors = np.minimum(amount, np.r_[amount[1:], amount[-1]])
        edges = np.r_[amount[0], neighbors]
        fade = np.linspace(0, 1, HOP, endpoint=False, dtype='f')
        for i in np.flatnonzero((edges[:-1] < 1) | (edges[1:] < 1)):
            s = slice(i*HOP, (i+1)*HOP)
            w = edges[i]+fade*(edges[i+1]-edges[i])
            result[s] = source[s]+w[:len(result[s]), None]*(result[s]-source[s])
    report["mechanical"] = dict(clicks=clicks, protected_frames=protected)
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
