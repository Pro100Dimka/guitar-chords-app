"""Experimental peak expansion. Never try to reconstruct hard-clipped samples."""
import numpy as np


def expand(x):
    if x.ndim != 1:
        raise ValueError('Expected mono audio')
    if len(x) < 4096:
        return x
    rms = np.sqrt(np.mean(x*x))
    if rms <= 1e-7:
        return x
    a = abs(x)
    limit = np.quantile(a, .999)
    if limit <= rms or limit >= 2.5*rms:
        return x
    # Hard clipping leaves a plateau of equal-valued loud samples.
    if np.mean((a[1:] > .9*limit) & (x[1:] == x[:-1])) > .005:
        return x
    # Increase only peaks, preserving the slope around zero. Bounding
    # the gain prevents isolated outliers from dominating normalization.
    power = np.minimum(a/np.float32(limit), 1.)**2
    y = x*(1+.5*power+power**4)
    return (y*(rms/np.sqrt(np.mean(y*y)))).astype(np.float32)
