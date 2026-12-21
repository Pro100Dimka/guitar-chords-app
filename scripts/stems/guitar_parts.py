"""FFT adapter for the shared Rust spatial analyser."""
import ctypes as ct
import wave
from contextlib import ExitStack
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from cleanup import inverse_fft, ordered_blocks, overlap_frames, windowed_fft

SIZE = 4096
HOP = 1024
WINDOW = np.hanning(SIZE).astype("f")


def spectra(x, pool=None):
    def transform(offset):
        count = min(64, (len(x) - offset + HOP - 1) // HOP)
        stop = offset + (count - 1) * HOP + SIZE
        block = np.pad(x[max(0, offset):stop], ((max(0, -offset), max(0, stop-len(x))), (0, 0)))
        frames = np.lib.stride_tricks.sliding_window_view(block, SIZE, axis=0)[::HOP]
        return offset, np.ascontiguousarray(windowed_fft(frames, WINDOW).transpose(0, 2, 1), dtype="complex64")

    offsets = range(-SIZE + HOP, len(x), HOP * 64)
    if pool is None:
        yield from map(transform, offsets)
    else:
        # Fixed batches bound memory even on long recordings.
        for start in range(0, len(offsets), 8):
            yield from pool.map(transform, offsets[start:start+8])


def synthesize(z, weights):
    block = np.zeros((len(z)*HOP+SIZE-HOP, 2), "f")
    if not weights.any():
        return block
    masked = np.multiply(z.transpose(0, 2, 1), weights[:, None], order="C")
    frames = (inverse_fft(masked) * WINDOW).transpose(0, 2, 1)
    overlap_frames(block, frames, 0, HOP, subtract=False)
    return block


def delayed_copy(x):
    # Regress each channel on the other plus a shifted copy. A long
    # delay can span multiple STFT frames, defeating per-bin coherence.
    size = 65536
    covariance = np.zeros((size+1, 3), np.complex128)
    def transform(start):
        return np.fft.rfft(x[start:start+size].T, n=2*size)

    for l, r in ordered_blocks(transform, range(0, len(x), size), workers=3):
        covariance[:, 0] += l * l.conj()
        covariance[:, 1] += r * r.conj()
        covariance[:, 2] += l * r.conj()
    ll, rr, lr = np.fft.irfft(covariance.T)
    if min(ll[0], rr[0]) < 1e-10:
        return True
    for auto, target, cross in ((ll, rr, lr), (rr, ll, lr[::-1])):
        residual = target[0] - lr[0]**2 / auto[0]
        if residual < 0.01 * target[0]:
            return True
        if auto is rr:
            cross = np.roll(cross, 1)
        # Fit the remaining component after projecting out zero lag.
        dot = cross - auto * (lr[0] / auto[0])
        denom = np.maximum(auto[0] - auto**2 / auto[0], auto[0]*1e-6)
        explained = dot**2 / (denom * residual)
        if max(explained[1:11026].max(), explained[-11025:].max()) > .80:
            return True
    return False


def independent_phrase(x):
    """Require different attacks AND different spectra even after time alignment."""
    a = np.concatenate([abs(z[:, 7:650]) for _, z in spectra(x)])
    left, right = a.transpose(2, 0, 1)

    def similarity(l, r):
        return (l*r).sum()/np.sqrt((l*l).sum()*(r*r).sum()+1e-15)

    def match(l, r):
        # Search both directions for echoes or a delayed stereo double.
        return max(similarity(l[max(i, 0):len(l)+min(i, 0)],
                              r[max(-i, 0):len(r)-max(i, 0)]) for i in range(-22, 23))

    def novelty(v):
        f = np.maximum(0, np.diff(v, axis=0)).sum(1)
        f = np.maximum(0, f-np.convolve(f, np.ones(11)/11, 'same'))
        return f/(np.sqrt(np.mean(f*f))+1e-8)

    def distinct(v, u):
        nearby = np.maximum.reduce([np.roll(u, j) for j in (-1, 0, 1)])
        return np.count_nonzero((v > 1.6) & (v > 2*nearby))

    for v in (left, right):
        # Reject diffuse noise without sustained spectral peaks.
        if np.mean(v.max(1)**2 > .04*(v*v).sum(1)) < .4:
            return False
    f, g = novelty(left), novelty(right)
    return (min(distinct(f, g), distinct(g, f)) >= 2 and match(f, g) < .82
            and match(left[:, :160], right[:, :160]) < .78 and not delayed_copy(x))


def wide_phrases(x, z):
    """Find sustained, decorrelated stereo passages hidden by a global pan peak."""
    from profiles import RATE, STEP
    from cleanup import ordered_blocks
    left, right = z.transpose(2, 0, 1)
    l, r = abs(left)**2, abs(right)**2

    def smooth(v):
        return np.convolve(v.sum(1), np.ones(5), 'same')

    if len(z) < 5:
        return []
    ll, rr = smooth(l), smooth(r)
    norm = np.sqrt(ll*rr)+1e-12
    wide = ((abs(smooth(left*right.conj())) < .44*norm)
            & (smooth(l*(l > 4*r)) > .21*ll) & (smooth(r*(r > 4*l)) > .21*rr)
            & (smooth(abs(left)*abs(right)) < .81*norm)
            & (np.minimum(ll, rr) > .001*(ll+rr).max()))
    # Bridge brief unisons, then verify each passage on the full attack clock.
    indices = np.flatnonzero(wide)
    runs = np.split(indices, np.flatnonzero(np.diff(indices) > 7)+1)
    spans = []
    for run in runs:
        if len(run)*STEP < 6*RATE:
            continue
        start, end = int(run[0])*STEP, min(len(x), int(run[-1]+1)*STEP)
        edges = np.linspace(start, end, round((end-start)/(4*RATE))+1, dtype=int).tolist()
        blocks = list(zip(edges, edges[1:]))
        passed = list(ordered_blocks(independent_phrase, (x[a:b] for a, b in blocks)))
        if sum(passed) < 2:
            continue
        for i, (a, b) in enumerate(blocks):
            if passed[i] or (0 < i < len(blocks)-1 and passed[i-1] and passed[i+1]):
                if spans and spans[-1][1] == a:
                    spans[-1][1] = b
                else:
                    spans.append([a, b])
    return spans


def phrase_masks(z, offset, spans, primary):
    from profiles import STEP
    # Identical weights on both complex channels keep the stereo image.
    # A shared partial has one owner. Complementary masks reconstruct the bus.
    centers = offset+SIZE//2+np.arange(len(z))*HOP
    gate = np.zeros(len(z))
    for start, end in spans:
        gate = np.maximum(gate, np.minimum(centers-start, end-centers)+3*STEP)
    if not gate.any():
        return np.broadcast_to(np.array([1., 0.], 'f'), (*z.shape[:2], 2))
    power = abs(z)**2
    local = power.copy()
    local[:, 1:] += .4*power[:, :-1]
    local[:, :-1] += .4*power[:, 1:]
    main, other = local[:, :, primary], local[:, :, 1-primary]
    weight = other**2/(other**2+main**2+1e-24)
    # The sparse phrase boundary can be several hops early or late. Open
    # slightly ahead of it, but return coherent solo frames to one track.
    l, r = z[:, 7:650].transpose(2, 0, 1)
    norm = np.sqrt((abs(l)**2).sum(1)*(abs(r)**2).sum(1))+1e-15
    coherence = abs((l*r.conj()).sum(1))/norm
    similarity = (abs(l)*abs(r)).sum(1)/norm
    solo = np.maximum((coherence-.55)/.30, (similarity-.81)/.13)
    weight *= (np.clip(gate/(5*HOP), 0, 1)*np.clip(1-solo, 0, 1))[:, None]
    return np.stack([1-weight, weight], axis=2)


def split(lib, x, folder, mix_spectrum=None, report=None, *, diagnostics=True):
    from separate import pack_pcm24
    from profiles import learn, observe
    if report is None:
        report = {}
    z_guitar = observe(x)
    if mix_spectrum is None:
        mix_spectrum = z_guitar

    def single():
        if not diagnostics:
            return 1
        level = abs(z_guitar)**2
        l, r = np.sqrt(level.sum((0, 1)))
        axis = (r-l)/(r+l+1e-15)
        report["parts"] = learn(z_guitar, mix_spectrum, [axis], x)[1]
        return 1

    if delayed_copy(x):
        return single()
    ptr, size = ct.c_void_p, ct.c_size_t
    lib.guitars_new.restype = ptr
    lib.guitars_scan.argtypes = [ptr, ptr, size]
    lib.guitars_count.argtypes = [ptr]
    lib.guitars_count.restype = size
    lib.guitars_axes.argtypes = [ptr, ptr]
    lib.guitars_profiles.argtypes = [ptr, ptr]
    lib.guitars_axes.restype = lib.guitars_profiles.restype = None
    lib.guitars_masks.argtypes = [ptr, ptr, size, ptr]
    lib.guitars_free.argtypes = [ptr]
    with ExitStack() as stack:
        state = lib.guitars_new()
        stack.callback(lib.guitars_free, state)
        pool = stack.enter_context(ThreadPoolExecutor(6))
        for _, z in spectra(x, pool):
            lib.guitars_scan(state, z.ctypes.data, len(z))
        n = lib.guitars_count(state)
        spans = []
        if n < 2:
            spans = wide_phrases(x, z_guitar)
            if not spans:
                return single()
            n = 2
            from profiles import STEP
            solo = np.ones(len(z_guitar), bool)
            for a, b in spans:
                solo[a//STEP:b//STEP] = False
            primary = int(np.argmax((abs(z_guitar[solo])**2).sum((0, 1))))
            axes = np.array([-.55, .55], "f")[::1-2*primary]
            report["wide_phrases_seconds"] = [[a/44100, b/44100] for a, b in spans]
        else:
            axes = np.empty(n, "f")
            lib.guitars_axes(state, axes.ctypes.data)
        gains, parts, energy = learn(z_guitar, mix_spectrum, axes, x)
        # A pan change alone is not evidence of two simultaneous parts.
        strong = energy > np.maximum(.015 * energy.max(1, keepdims=True),
                                     .08 * energy.sum(0, keepdims=True))
        overlap = (strong & (strong.sum(0) >= 2)).sum(1)
        if np.min(overlap) < 3:
            return single()
        report["parts"] = parts
        if not spans:
            lib.guitars_profiles(state, gains.ctypes.data)
        tracks = []
        for i in range(n):
            w = stack.enter_context(wave.open(str(folder / f"Гитара {i+1}.wav"), "wb"))
            w.setparams((2, 3, 44100, 0, "NONE", "NONE"))
            tracks.append(w)
        norm = (WINDOW**2).reshape(-1, HOP).sum(0)
        tail = np.zeros((n, SIZE-HOP, 2), "f")
        def batches():
            # Rust mask history depends on all previous frames. Only the
            # independent inverse FFTs can run ahead of the ordered writer.
            pending = []
            for offset, z in spectra(x, pool):
                if spans:
                    masks = phrase_masks(z, offset, spans, primary)
                else:
                    masks = np.empty((*z.shape[:2], n), "f")
                    lib.guitars_masks(state, z.ctypes.data, len(z), masks.ctypes.data)
                pending.append((offset, len(z)*HOP, [
                    pool.submit(synthesize, z, masks[:, :, i]) for i in range(n)]))
                if len(pending) >= 3:
                    yield pending.pop(0)
            yield from pending

        for offset, length, jobs in batches():
            for i, w in enumerate(tracks):
                block = jobs[i].result()
                block[:SIZE-HOP] += tail[i]
                tail[i] = block[length:]
                samples = block[:length].reshape(-1, HOP, 2)
                samples /= norm[None, :, None]
                samples = block[max(0, -offset):min(length, len(x)-offset)]
                pcm = np.clip(np.rint(samples*8388608), -8388608, 8388607).astype("<i4")
                w.writeframesraw(pack_pcm24(pcm))
        return n
