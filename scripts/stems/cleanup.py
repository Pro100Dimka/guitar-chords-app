"""Preconditioning for 44.1 kHz stereo guitar estimates."""
from collections import deque
from contextvars import ContextVar
from concurrent.futures import ThreadPoolExecutor
import os
import sys

import numpy as np


# Per import, scoped to the calling thread. Other mobile callers stay serial.
mobile_workers = ContextVar("mobile_workers", default=1)
MIN_CLEAN_SAMPLES = 4*44100


def windowed_fft(frames, window):
    """Pack the overlapping stereo views once, contiguous along the FFT axis."""
    samples = np.multiply(frames, window, order="C")
    size = samples.shape[-1]
    return np.fft.rfft(samples.reshape(-1, size)).reshape(*samples.shape[:-1], size//2+1)


def inverse_fft(spectrum):
    """Batch independent channels and frames, retaining their original order."""
    bins = spectrum.shape[-1]
    return np.fft.irfft(spectrum.reshape(-1, bins)).reshape(*spectrum.shape[:-1], 2*(bins-1))


def ordered_blocks(func, starts, workers=6):
    """Bound memory and apply overlapping corrections in their original order."""
    mobile = sys.platform == "ios" or hasattr(sys, "getandroidapilevel")
    width = min(workers, mobile_workers.get() if mobile else (os.cpu_count() or 1))
    pending = deque()
    with ThreadPoolExecutor(width) as pool:
        for start in starts:
            pending.append(pool.submit(func, start))
            if len(pending) >= width+1:
                yield pending.popleft().result()
        for job in pending:
            yield job.result()


def overlap_frames(out, frames, offset, hop, *, subtract=True):
    """Apply a batch of [frame, sample, channel] in original per-sample order."""
    count, size, channels = frames.shape
    if size % hop or offset % hop:
        raise ValueError('Unaligned overlap')
    op = np.subtract if subtract else np.add
    # For any given output sample the oldest contributing frame has the
    # largest within-frame offset. Preserve rounding after each operation.
    for part in range(size-hop, -1, -hop):
        start = offset+part
        first = max(0, -start//hop)
        stop = min(count, (len(out)-start)//hop)
        if stop > first:
            block = out[start+first*hop:start+stop*hop].reshape(-1, hop, channels)
            op(block, frames[first:stop, part:part+hop], out=block)
        tail = start+stop*hop
        if first <= stop < count and tail < len(out):
            op(out[tail:], frames[stop, part:part+len(out)-tail], out=out[tail:])


def echo(x, fixed=None):
    # Require a recurring sharp cepstral peak, not just repeating notes.
    n = 131072 if fixed is not None and fixed >= 22050 else 65536
    peaks = []
    # The second peak must be measured even on the shortest recordings
    # that have four complete first-lag observations.
    hop = min(n//2, max(n//4, (len(x)-n)//3)) if n > 65536 else n
    def cepstrum(i):
        a = x[i:i+n]
        if abs(a).max() < .001:
            return None
        mag = abs(np.fft.rfft(a.T))
        cep = np.fft.irfft(np.log(np.maximum(mag, mag.max()*1e-6)))
        if fixed is not None:
            return cep[:, fixed].mean()
        return cep[:, 1764:22051].mean(0)

    for peak in ordered_blocks(cepstrum, range(0, len(x)-n+1, hop), workers=3):
        if peak is not None:
            peaks.append(peak)
    if len(peaks) < 4:
        return 0, 0.
    peaks = np.asarray(peaks)
    if fixed is not None:
        return fixed, 2*float(np.median(peaks))/(1-fixed/n)
    median = np.median(peaks, axis=0)
    k = int(np.argmax(abs(median)))
    lag = k + 1764
    gain = 2 * float(median[k]) / (1 - lag/n)
    if np.mean(peaks[:, k]*np.sign(gain) > .025) < .75:
        return 0, 0.
    return lag, gain


def _probes(audio, subtract=None):
    """Compact half-second observations, independent of the reference stem."""
    window = np.hanning(4096).astype('f')
    if len(audio) < len(window):
        return ()
    def windows(x):
        return np.lib.stride_tricks.sliding_window_view(x, len(window), axis=0)[::22050]

    frames = windows(audio)
    other = windows(subtract) if subtract is not None else None
    probes = []
    for i in range(0, len(frames), 32):
        block = frames[i:i+32]
        if other is not None:
            # Only the sampled windows need a residual, not the whole song.
            block = block-other[i:i+32]
        probes.append(np.fft.rfft(block*window, axis=-1)[:, :, 8:650].copy())
    return probes


def leakage(x, ref, local=None):
    return _probe_leakage(_probes(x), _probes(ref), local)


def _probe_leakage(left, right, local=None):
    # A direct copy has a stable signed gain in reference-dominated bins.
    estimates = []
    for block, (g, r) in enumerate(zip(left, right, strict=True)):
        magnitude = abs(r)
        peaks = magnitude.max((1, 2))
        mask = magnitude > .1*peaks[:, None, None]
        for j in np.flatnonzero((peaks >= .3) & (mask.sum((1, 2)) >= 8)):
            ratio = g[j][mask[j]]/r[j][mask[j]]
            value = float(np.median(ratio.real))
            estimates.append(value)
            if local is not None and .025 <= value <= .35:
                if np.median(abs(ratio-value)) < .32*value:
                    local.append(((32*block+int(j))*22050, value))
    if len(estimates) < 8:
        return 0., 0.
    v = np.asarray(estimates)
    gain = float(np.median(v))
    return gain, float(np.mean(abs(v-gain) < abs(gain)*.4))


def flux(x, stereo=False):
    if x.ndim != 2 or x.shape[1] not in (1, 2):
        raise ValueError("Expected mono or stereo frames")
    window = np.hanning(1024).astype("f")
    chunks = []
    for i in range(0, len(x)-1023, 131072):
        a = x[i:i+131072]
        a = a[:len(a)//1024*1024].reshape(-1, 1024, x.shape[1])
        mag = abs(np.fft.rfft(a*window[None, :, None], axis=1))[:, 4:240]
        chunks.append(mag if stereo else mag.mean(2))
    return np.maximum(np.diff(np.concatenate(chunks), axis=0), 0).sum(1)


def safe(x, y, interference):
    a, b = flux(x), flux(y)
    hot = a > max(np.quantile(a, .97), .01)
    # Exclude peaks explained by the predicted interference itself.
    hot &= flux(interference) < .3*a
    near = np.maximum.reduce([b, np.r_[0, b[:-1]], np.r_[b[1:], 0]])
    return (abs(y).max() < 1 and hot.any() and np.all(near[hot] >= .8*a[hot])
            and np.mean(y*y) > .2*np.mean(x*x))


def local_copy(x, ref, local):
    """Require four consecutive half-second observations of the same copy."""
    if len(local) < 4:
        return x
    envelope = np.zeros(len(x), 'f')
    for k in range(len(local)-3):
        group = local[k:k+4]
        start, end = group[0][0], group[-1][0]+4096
        if end-start != 3*22050+4096:
            continue
        values = [v for _, v in group]
        if max(values) > 1.25*min(values):
            continue
        ramp = np.minimum(1, np.minimum(np.arange(end-start), np.arange(end-start)[::-1])/4096)
        envelope[start:end] = np.maximum(envelope[start:end], min(values)*ramp)
    if not envelope.any():
        return x
    component = envelope[:, None]*ref
    candidate = x-component
    if abs(np.sum(candidate*component)) < .35*abs(np.sum(x*component)) and safe(x, candidate, component):
        return candidate
    return x


def delayed_transfer(cross, rp, gp, size, band):
    """Accept a short delay only when separate peaks agree across time."""
    modulus = abs(cross)
    power = np.sqrt(gp*rp+1e-12)
    magnitude = modulus/(rp+1e-12)
    likely = ((magnitude > .012) & (magnitude < .38) & (modulus > .93*power)
              & (rp > .0005*rp.max(1, keepdims=True)))
    peaks = likely[:, 1:-1] & (rp[:, 1:-1] > rp[:, :-2]) & (rp[:, 1:-1] >= rp[:, 2:])
    frames = np.flatnonzero(peaks.sum(1) >= 3)
    if len(frames) < 5:
        return None
    # Phase-only correlation prevents one loud frequency from setting
    # the lag. A different phase per bin could fit unrelated guitar notes.
    i, j = np.nonzero(peaks[frames])
    j += 1
    values = cross[frames[i], j]
    weights = values/(abs(values)+1e-12)
    phasors = np.zeros(size//2+1, 'complex64')
    np.add.at(phasors, j+band.start, weights)
    corr = np.fft.irfft(phasors)*(.5*size/len(j))
    lags = np.arange(-64, 65)
    # Signed correlation also detects inverted residuals from source
    # subtraction. Require the same polarity and delay across peaks.
    lag = int(lags[abs(corr[lags]).argmax()])
    if abs(corr[lag]) < .85 or abs(corr[lag]) < corr[0]+.05:
        return None
    rotation = np.exp(-2j*np.pi*lag*np.arange(band.start, band.stop)/size).astype('complex64')
    if corr[lag] < 0:
        rotation *= -1
    aligned = (cross*rotation.conj()).real
    valid = likely & (aligned > .91*power)
    agree = peaks & valid[:, 1:-1]
    valid &= (agree.sum(1) >= 3)[:, None]
    return valid, rotation, aligned


def spectral_copy(x, ref, row, bass=False, vocal=False):
    """Suppress short, frequency-dependent copies confirmed in both channels."""
    # Resolve neighboring low partials without subtracting the entire
    # guitar low end. Keep shorter windows for percussion and vocals.
    size = 8192 if bass else 2048
    hop = size//2
    band = slice(5, 210) if bass else slice(2, 420)
    window = np.sqrt(np.hanning(size+1)[:-1]).astype('f')
    result = x
    affected = 0

    def process(start):
        count = min(96, (len(x)-start+hop-1)//hop)
        left, right = start-2*hop, start+(count+3)*hop

        def fft(y):
            block = y[max(0, left):right]
            if left < 0 or right > len(x):
                block = np.pad(block, ((max(0, -left), max(0, right-len(x))), (0, 0)))
            frames = np.lib.stride_tricks.sliding_window_view(block, size, axis=0)[::hop]
            return windowed_fft(frames, window)

        def smooth(a):
            # Five frames, three neighboring frequency bins.
            s = a[:-4]+a[1:-3]+a[2:-2]+a[3:-1]+a[4:]
            s[:, 1:-1] += .5*(s[:, :-2]+s[:, 2:])
            return s

        r = fft(ref)[:, :, band]
        rp = smooth((r.real**2+r.imag**2).sum(1))
        if rp.max() < .001:
            return 0, ()
        g = fft(x)[:, :, band]
        gp = smooth((g.real**2+g.imag**2).sum(1))
        dot = smooth((r.real*g.real+r.imag*g.imag).sum(1))
        gain = dot/(rp+1e-12)
        coherence = dot/np.sqrt(gp*rp+1e-12)
        supported = ((gain > .012) & (gain < .38) & (coherence > .86)
                     & (rp > .0005*rp.max(1, keepdims=True)))
        # One shared sustained frequency is insufficient evidence.
        # Require simultaneous support across multiple bands.
        peaks = supported[:, 1:-1] & (rp[:, 1:-1] > rp[:, :-2]) & (rp[:, 1:-1] >= rp[:, 2:])
        # Insist on distinct spectral peaks, not two sides of one Hann lobe
        # straddling a fixed band boundary.
        span = peaks.shape[1]-1-peaks.argmax(1)-peaks[:, ::-1].argmax(1)
        rich = peaks.any(1) & (span >= (4 if bass else 6))
        supported &= rich[:, None]
        if not bass:
            imaginary = smooth((r.real*g.imag-r.imag*g.real).sum(1))
            cross = dot+1j*imaginary
            transfer = delayed_transfer(cross, rp, gp, size, band)
            if transfer is not None:
                valid, rotation, aligned = transfer
                valid &= aligned > dot
                gain = gain.astype('complex64')
                gain[valid] = (rotation*aligned/(rp+1e-12))[valid]
                coherence[valid] = aligned[valid]/np.sqrt(gp[valid]*rp[valid]+1e-12)
                supported |= valid
            if vocal:
                # A moving vocal partial may bleed without its neighbours.
                # Require the same complex stereo ratio over five frames
                # while the reference energy changes markedly. Reject
                # steady shared pitches and low-level spectral sidelobes.
                modulus = abs(cross)
                similarity = modulus/np.sqrt(gp*rp+1e-12)
                match = ((similarity > .94) & (modulus > .012*rp) &
                         (modulus < .32*rp) & (rp > .005*rp.max(1, keepdims=True)))
                positions = start+np.arange(count)*hop
                match[(positions < 2*hop) | (positions+size+2*hop > len(x))] = False
                frame, freq = np.nonzero(match & ~supported)
                if len(frame):
                    levels = np.stack([np.sum(abs(r[frame+i, :, freq])**2, axis=1)
                                       for i in range(5)])
                    moving = ((levels.max(0) > 4*levels.min(0)) &
                              (levels[2] > .15*levels.max(0)))
                    frame, freq = frame[moving], freq[moving]
                    gain = gain.astype('complex64', copy=False)
                    gain[frame, freq] = cross[frame, freq]/(rp[frame, freq]+1e-12)
                    coherence[frame, freq] = similarity[frame, freq]
                    supported[frame, freq] = True
        n = np.count_nonzero(supported)
        if not n:
            return 0, ()
        # Recheck each prediction against the guitar before subtraction.
        # Sparse leakage is typical. For dense copies contiguous operations
        # cost less than gathering and scattering individual stereo pairs.
        sparse = n < supported.size//4
        if sparse:
            frame, freq = np.nonzero(supported)
            predicted = r[frame+2, :, freq]*gain[frame, freq, None]
            residual = g[frame+2, :, freq]-predicted
            coherence = coherence[frame, freq]
        else:
            predicted = r[2:-2]*gain[:, None]
            residual = g[2:-2]-predicted
        energy = (abs(predicted)**2).sum(1)
        mismatch = (abs(residual)**2).sum(1)
        quality = np.clip((coherence-.86)/.13, 0, 1)
        weight = quality * np.clip(1-mismatch/(energy+1e-12), 0, 1)
        if not sparse:
            weight *= supported
        matches = int(np.count_nonzero(weight > .1))
        if not weight.any():
            return 0, ()
        if sparse:
            keep = weight != 0
            active, index = np.unique(frame[keep], return_inverse=True)
        else:
            active = np.flatnonzero(weight.any(1))
        removed = np.zeros((len(active), 2, size//2+1), 'complex64')
        if sparse:
            removed[index, :, band.start+freq[keep]] = predicted[keep]*(.8*weight[keep, None])
        else:
            removed[:, :, band] = predicted[active]*(.8*weight[active, None])
        frames = inverse_fft(removed)*window
        return matches, zip((start+active*hop).tolist(), frames)

    starts = range(-hop, len(x), 96*hop)
    for matches, frames in ordered_blocks(process, starts):
        affected += matches
        if not frames:
            continue
        if result is x:
            result = x.copy()
        for offset, frame in frames:
            lo, hi = max(0, offset), min(len(x), offset+size)
            result[lo:hi] -= frame[:, lo-offset:hi-offset].T
    row["matched_bins"] = affected
    if result is x or not affected:
        return x
    # Leave a local dry margin around overloaded peaks. An existing
    # clipped sample must not disable subtraction in all other passages.
    overload = np.flatnonzero((result < -1) | (result > 1-2**-23))
    if len(overload):
        for j in np.unique(overload//(2*hop)):
            lo, hi = max(0, (j-1)*hop), min(len(x), (j+2)*hop)
            position = np.arange(lo, hi)
            wet = np.clip(np.maximum(j*hop-position, position-(j+1)*hop)/hop, 0, 1)
            result[lo:hi] = x[lo:hi]+wet[:, None]*(result[lo:hi]-x[lo:hi])
    if not np.isfinite(result).all():
        return x
    row["spectral_removed"] = True
    return result


def recover(x, ref, mix, expected):
    """Return only locally corroborated, in-phase energy from the other bus."""
    size, hop = 4096, 2048
    window = np.sqrt(np.hanning(size+1)[:-1]).astype("f")
    correction = np.zeros_like(x)
    for start in range(-hop, len(x), 32*hop):
        starts = range(start, min(start+32*hop, len(x)), hop)
        stop = starts[-1]+size

        def fft(y):
            block = np.pad(y[max(start, 0):stop], ((max(-start, 0), max(stop-len(x), 0)), (0, 0)))
            frames = np.lib.stride_tricks.sliding_window_view(block, size, axis=0)[::hop]
            return windowed_fft(frames, window)

        g, r = fft(x), fft(ref)
        residual = fft(mix)-g
        power = np.sum(abs(g)**2, axis=1)
        gain = np.sum((r*g.conj()).real, axis=1)/(power+1e-12)
        error = np.sum(abs(r-g*gain[:, None])**2+abs(residual-r)**2, axis=1)
        confidence = np.clip(1-error/(power*gain**2+1e-12), 0, 1)
        confidence *= np.clip(2-abs(gain-expected)/(.5*expected), 0, 1)
        confidence[:, :7] = confidence[:, 650:] = 0
        frames = np.fft.irfft(r*confidence[:, None], axis=-1)*window
        for i, frame in zip(starts, frames):
            lo, hi = max(0, i), min(i+size, len(x))
            correction[lo:hi] += frame[:, lo-i:hi-i].T
    return correction


def clean(x, references, mix=None, report=None):
    if report is None:
        report = {}

    def remove_leakage(x, label, ref, guitar):
        local = []
        probes = _probes(ref)
        gain, stability = _probe_leakage(guitar, probes, local)
        row = report[label] = dict(gain=gain, stability=stability, removed=False)
        # A guitar component routed to "other" can be recovered only if
        # both it and the original confirm the same missing coherent gain.
        # Do not add the entire other stem (it can contain keys or vocals).
        if mix is not None and label == "Прочие звуки":
            lost, confidence = _probe_leakage(probes, guitar)
            observed, consistency = _probe_leakage(_probes(mix, x), guitar)
            row.update(guitar_copy=lost, original_excess=observed, restored=False)
            if (.04 <= lost <= .35 and min(confidence, consistency) >= .75
                    and abs(observed-lost) < .2*lost):
                correction = recover(x, ref, mix, lost)
                candidate = x+correction
                if (abs(_probe_leakage(_probes(mix, candidate), guitar)[0]) < .25*lost
                        and safe(x, candidate, correction)):
                    x = candidate
                    row["restored"] = True
                return x
        if not (.025 <= gain <= .35 and stability >= .7):
            if label != "Прочие звуки":
                candidate = local_copy(x, ref, local)
                row["local_removed"] = candidate is not x
                x = candidate if candidate is not x else spectral_copy(
                    x, ref, row, bass=label == "Бас", vocal=label == "Вокал")
            return x
        y = x - np.float32(gain)*ref
        if abs(_probe_leakage(_probes(y), probes)[0]) < gain*.25 and safe(x, y, np.float32(gain)*ref):
            print("Leakage", label, round(gain, 3))
            row["removed"] = True
            x = y
        return x

    guitar = None
    for label, ref in references:
        if len(ref) == len(x) and len(x) >= MIN_CLEAN_SAMPLES:
            if guitar is None:
                guitar = _probes(x)
            cleaned = remove_leakage(x, label, ref, guitar)
            if cleaned is not x:
                guitar = None
                x = cleaned
            del cleaned
        # Release this stem before advancing the lazy WAV reader.
        del ref
    del guitar
    if len(x) < MIN_CLEAN_SAMPLES:
        return x
    lag, gain = echo(x)
    report["delay"] = dict(samples=lag, gain=gain, removed=False)
    if .10 <= abs(gain) <= .65:
        # The second cepstral coefficient has opposite signs for a single
        # copy and a feedback train. The wrong inverse creates a new echo
        # at twice the lag even when the first peak has disappeared.
        second = echo(x, 2*lag)[1]
        feedback = second > .15*gain**2
        # Finite cepstral windows bias the amplitude of long delays. Refine
        # the inverse filter against the residual at the same physical lag.
        for step in range(3):
            y = x.copy()
            if feedback:
                y[lag:] -= gain*x[:-lag]
            else:
                for i in range(lag, len(x), lag):
                    block = y[i:i+lag]
                    block -= gain*y[i-lag:i-lag+len(block)]
            residual = echo(y, lag)[1]
            if abs(residual) < .005 or step == 2 or not .10 <= abs(gain+residual) <= .65:
                break
            gain += residual
        residual2 = echo(y, 2*lag)[1]
        report["delay"].update(feedback=feedback, gain=gain, residual=residual, residual2=residual2)
        if (abs(residual) < abs(gain)*.15 and abs(residual2) < max(.015, abs(second))
                and safe(x, y, x-y)):
            print("Echo", lag, round(gain, 3))
            report["delay"]["removed"] = True
            x = y
    return x
