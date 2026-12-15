"""FFT adapter for the shared Rust spatial analyser."""
import ctypes as ct
import wave
from contextlib import ExitStack
import numpy as np

SIZE = 4096
HOP = 1024
WINDOW = np.hanning(SIZE).astype("f")


def spectra(x):
    for offset in range(-SIZE + HOP, len(x), HOP * 64):
        count = min(64, (len(x) - offset + HOP - 1) // HOP)
        stop = offset + (count - 1) * HOP + SIZE
        block = np.pad(x[max(0, offset):stop], ((max(0, -offset), max(0, stop-len(x))), (0, 0)))
        frames = np.lib.stride_tricks.sliding_window_view(block, SIZE, axis=0)[::HOP]
        yield offset, np.ascontiguousarray(np.fft.rfft(frames * WINDOW, axis=-1).transpose(0, 2, 1), dtype="complex64")


def delayed_copy(x):
    # Regress each channel on the other plus a shifted copy. A long
    # delay can span multiple STFT frames, defeating per-bin coherence.
    size = 65536
    covariance = np.zeros((size+1, 3), np.complex128)
    for start in range(0, len(x), size):
        l, r = np.fft.rfft(x[start:start+size].T, n=2*size)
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


def split(lib, x, folder):
    if delayed_copy(x):
        return 1
    ptr, size = ct.c_void_p, ct.c_size_t
    lib.guitars_new.restype = ptr
    lib.guitars_scan.argtypes = [ptr, ptr, size]
    lib.guitars_count.argtypes = [ptr]
    lib.guitars_count.restype = size
    lib.guitars_masks.argtypes = [ptr, ptr, size, ptr]
    lib.guitars_free.argtypes = [ptr]
    with ExitStack() as stack:
        state = lib.guitars_new()
        stack.callback(lib.guitars_free, state)
        for _, z in spectra(x):
            lib.guitars_scan(state, z.ctypes.data, len(z))
        n = lib.guitars_count(state)
        print("Гитарные партии:", n, flush=True)
        if n < 2:
            return n
        tracks = []
        for i in range(n):
            w = stack.enter_context(wave.open(str(folder / f"Гитара {i+1}.wav"), "wb"))
            w.setparams((2, 3, 44100, 0, "NONE", "NONE"))
            tracks.append(w)
        norm = (WINDOW**2).reshape(-1, HOP).sum(0)
        tail = np.zeros((n, SIZE-HOP, 2), "f")
        for offset, z in spectra(x):
            masks = np.empty((*z.shape[:2], n), "f")
            lib.guitars_masks(state, z.ctypes.data, len(z), masks.ctypes.data)
            length = len(z)*HOP
            for i, w in enumerate(tracks):
                frames = np.fft.irfft(z * masks[:, :, i, None], axis=1) * WINDOW[None, :, None]
                block = np.zeros((length+SIZE-HOP, 2), "f")
                block[:SIZE-HOP] = tail[i]
                for j, frame in enumerate(frames):
                    block[j*HOP:j*HOP+SIZE] += frame
                tail[i] = block[length:]
                samples = block[:length].reshape(-1, HOP, 2)
                samples /= norm[None, :, None]
                samples = block[max(0, -offset):min(length, len(x)-offset)]
                pcm = np.clip(np.rint(samples*8388608), -8388608, 8388607).astype("<i4")
                w.writeframesraw(pcm.view("u1").reshape(-1, 4)[:, :3].tobytes())
        return n
