"""Deterministic mono effect stress tests, 44.1 kHz, constant RMS."""
import numpy as np
from scipy.signal import fftconvolve, resample_poly


def effects(x):
    sr = 44100
    rms = np.sqrt(np.mean(x**2))

    def equal(y):
        return (y*rms/max(1e-10, np.sqrt(np.mean(y**2)))).astype('f')

    # Soft clipping with oversampling to reduce aliasing.
    up = resample_poly(x, 4, 1)
    drive = equal(resample_poly(np.tanh(up/max(1e-10, rms)), 1, 4)[:len(x)])
    # Synthetic diffuse room tail, 20 ms predelay, 1.2 s RT60.
    t = np.arange(round(sr*1.2))/sr
    ir = np.random.default_rng(17).normal(size=t.size)*10**(-3*t/1.2)
    ir[:round(.02*sr)] = 0
    wet = equal(fftconvolve(x, ir)[:len(x)])
    room = equal(x+.5*wet)
    # Unison double with timing variation, not a different guitar part.
    pos = np.arange(len(x))
    lag = sr*(.024+.004*np.sin(2*np.pi*.6*pos/sr))
    double = equal(x+.8*np.interp(pos-lag, pos, x, left=0))
    return dict(dry=x, drive=drive, room=room, double=double)
