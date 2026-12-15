"""Preconditioning for 44.1 kHz stereo guitar estimates."""
import numpy as np


def echo(x, fixed=None):
    # Require a recurring sharp cepstral peak, not just repeating notes.
    n = 65536
    peaks = []
    for i in range(0, len(x)-n+1, n):
        a = x[i:i+n]
        if abs(a).max() < .001:
            continue
        mag = abs(np.fft.rfft(a.T))
        cep = np.fft.irfft(np.log(np.maximum(mag, mag.max()*1e-6)))
        peaks.append(cep[:, 1764:13231].mean(0))
    if len(peaks) < 4:
        return 0, 0.
    peaks = np.asarray(peaks)
    median = np.median(peaks, axis=0)
    k = int(np.argmax(abs(median))) if fixed is None else fixed-1764
    lag = k + 1764
    gain = 2 * float(median[k]) / (1 - lag/n)
    if fixed is None and np.mean(peaks[:, k]*np.sign(gain) > .025) < .75:
        return 0, 0.
    return lag, gain


def leakage(x, ref):
    # A direct copy has a stable signed gain in reference-dominated bins.
    estimates = []
    window = np.hanning(4096).astype("f")
    for i in range(0, len(x)-4095, 22050):
        r = np.fft.rfft(ref[i:i+4096].T * window)[:, 8:650]
        if abs(r).max() < .3:
            continue
        g = np.fft.rfft(x[i:i+4096].T * window)[:, 8:650]
        mask = abs(r) > .1*abs(r).max()
        if mask.sum() >= 8:
            estimates.append(float(np.median((g[mask]/r[mask]).real)))
    if len(estimates) < 8:
        return 0., 0.
    v = np.asarray(estimates)
    gain = float(np.median(v))
    return gain, float(np.mean(abs(v-gain) < abs(gain)*.4))


def flux(x):
    window = np.hanning(1024).astype("f")
    chunks = []
    for i in range(0, len(x)-1023, 131072):
        a = x[i:i+131072]
        a = a[:len(a)//1024*1024].reshape(-1, 1024, 2)
        mag = abs(np.fft.rfft(a*window[None, :, None], axis=1))[:, 4:240]
        chunks.append(mag.mean(2))
    return np.maximum(np.diff(np.concatenate(chunks), axis=0), 0).sum(1)


def safe(x, y, interference):
    a, b = flux(x), flux(y)
    hot = a > max(np.quantile(a, .97), .01)
    # Exclude peaks explained by the predicted interference itself.
    hot &= flux(interference) < .3*a
    near = np.maximum.reduce([b, np.r_[0, b[:-1]], np.r_[b[1:], 0]])
    return (abs(y).max() < 1 and hot.any() and np.all(near[hot] >= .8*a[hot])
            and np.mean(y*y) > .2*np.mean(x*x))


def clean(x, references):
    if len(x) < 176400:
        return x
    for label, ref in references:
        if len(ref) != len(x):
            continue
        gain, stability = leakage(x, ref)
        if not (.025 <= gain <= .35 and stability >= .7):
            continue
        y = x - np.float32(gain)*ref
        if abs(leakage(y, ref)[0]) < gain*.25 and safe(x, y, np.float32(gain)*ref):
            print("Leakage", label, round(gain, 3))
            x = y
    lag, gain = echo(x)
    if .10 <= abs(gain) <= .65:
        # Finite cepstral windows bias the amplitude of long delays. Refine
        # the inverse filter against the residual at the same physical lag.
        for step in range(3):
            y = x.copy()
            for i in range(lag, len(x), lag):
                block = y[i:i+lag]
                block -= gain*y[i-lag:i-lag+len(block)]
            residual = echo(y, lag)[1]
            if abs(residual) < .005 or step == 2 or not .10 <= gain+residual <= .65:
                break
            gain += residual
        if abs(residual) < abs(gain)*.15 and safe(x, y, x-y):
            print("Echo", lag, round(gain, 3))
            x = y
    return x
