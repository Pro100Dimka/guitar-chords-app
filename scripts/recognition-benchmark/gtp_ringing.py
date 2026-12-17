"""Offline repeated-pitch review on mono audio sampled at 16 kHz."""
from functools import lru_cache

import numpy as np


@lru_cache(maxsize=88)
def basis(midi):
    # Four harmonics over 48 ms. Short overlapping hops retain the phase
    # trajectory on both sides of a potentially imprecise model onset.
    freqs = 440*2**((midi-69)/12)*np.arange(1, 5)
    return (np.hanning(768)*np.exp(-2j*np.pi*freqs[:, None]*np.arange(768)/16000)
            ).astype(np.complex64)


def ringing(audio, midi, start):
    pos = round(start*16000)
    if pos < 1024 or pos+1024 > len(audio) or not 34 <= midi <= 88:
        return False
    chunk = audio[pos-1024:pos+1024]
    windows = np.lib.stride_tricks.sliding_window_view(chunk, 768)[::128]
    z = np.einsum('ij,kj->ik', windows, basis(midi))
    mag = abs(z)
    before = np.median(mag[:3], axis=0)
    # Require actual sustained tone, not an empty bin or background noise.
    peak = before.max()
    if peak < 1e-6 or peak < np.sqrt(np.mean(chunk**2))*40:
        return False
    strong = before >= .2*peak
    if not strong[0] or strong.sum() < 2:
        return False
    # A new pick can start at the same level as a decaying note. Keep it
    # if the phase steps stop agreeing or new partials emerge.
    step = z[1:]*z[:-1].conj()
    change = abs(np.angle(step[1:]*step[:-1].conj()))
    if np.any(mag[3:].max(axis=0) > 1.35*before+.10*peak):
        return False
    steady = ((mag.min(axis=0) > .35*before)
              & (change.max(axis=0) < .35))
    # A weak re-pick can have a smooth local transition because the
    # analysis windows overlap. Check cumulative phase against the
    # pre/post carrier, not just differences between adjacent hops.
    outer = np.concatenate((step[:2], step[-2:]))
    advance = np.angle(outer.sum(axis=0))
    phase = np.angle(z[-1]*z[0].conj()*np.exp(-1j*len(step)*advance))
    steady &= abs(phase) < np.pi/3
    return bool(steady[0] and (steady & strong).sum() >= 2)


def review(audio, notes):
    """Return kept and rejected [start, MIDI, end] events without mutation."""
    last = {}
    keep, reject = [], []
    ordered = sorted(notes, key=lambda row: row[0])
    times = np.array([row[0] for row in ordered])
    for n in ordered:
        t, m = n[:2]
        prev = last.get(m)
        if prev is not None and t-prev[0] <= .6 and ringing(audio, m, t):
            # A partial repetition of the previous grip is still a
            # plausible strum. Only veto carry-over alongside a new
            # pitch when no second string repeats from the same attack.
            def pitches(at):
                lo, hi = times.searchsorted([at-.05, at+.05])
                return {row[1] for row in ordered[lo:hi]}

            old, new = pitches(prev[0]), pitches(t)
            if new-old and old & new == {m}:
                reject.append(n)
                continue
        last[m] = n
        keep.append(n)
    return keep, reject
