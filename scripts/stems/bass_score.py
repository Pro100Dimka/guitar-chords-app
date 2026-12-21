"""Monophonic bass from an isolated 16 kHz stem, shared by mobile and Direct."""
import numpy as np

STANDARD = (28, 33, 38, 43)
HOP = .01


def _contour(audio):
    # Anti-alias before decimating. At 4 kHz a 100 ms window still covers
    # three cycles of C1. Bound FFT scratch space independently of song length.
    taps = np.arange(-24, 25)
    kernel = np.sinc(.18*taps)*np.hanning(len(taps))
    x = np.convolve(audio, (kernel/kernel.sum()).astype("f"), "same")[::4]
    x = np.pad(x, (200, 200))
    frames = np.lib.stride_tricks.as_strided(
        x, (1+(len(x)-400)//40, 400), (40*x.itemsize, x.itemsize), writeable=False)
    result = np.zeros((len(frames), 4))
    window = np.hanning(400).astype("f")
    correction = np.correlate(window, window, "full")[399:525]
    prior = np.zeros(200)
    for offset in range(0, len(frames), 192):
        block = frames[offset:offset+192]
        y = (block-block.mean(axis=1, keepdims=True))*window
        spectrum = abs(np.fft.rfft(y, 800))
        corr = np.fft.irfft(spectrum**2, 800)[:, :126]/correction
        level = np.sqrt(np.maximum(0, corr[:, 0]))
        corr /= np.maximum(corr[:, :1], 1e-12)
        # Prefer the first strong periodic peak to multiples of its period.
        local = (corr[:, 1:-1] > corr[:, :-2]) & (corr[:, 1:-1] >= corr[:, 2:])
        local[:, :10] = False
        peaks = np.where(local, corr[:, 1:-1], 0)
        lag = 1+np.argmax(peaks >= np.maximum(.60, .91*peaks.max(1, keepdims=True)), axis=1)
        row = np.arange(len(block))
        a, h, c = (corr[row, lag+i] for i in (-1, 0, 1))
        shift = np.clip(.5*(c-a)/np.maximum(2*h-a-c, 1e-9), -.5, .5)
        midi = 69+12*np.log2(4000/((lag+shift)*440))
        # Repeated attacks on a held pitch need fresh upper partials.
        bands = np.sqrt(spectrum[:, :200])
        flux = np.maximum(0, np.diff(bands, axis=0, prepend=prior[None]))[:, 18:].sum(1)
        prior = bands[-1]
        result[offset:offset+len(block)] = np.column_stack((midi, h, level, flux))
    return result.T


def detect(audio):
    if audio is None or len(audio) < 1600:
        return []
    pitch, confidence, level, flux = _contour(audio)
    ref = np.percentile(level, 98)
    if ref < .0005:
        return []
    valid = (confidence >= .60) & (level > max(.00025, .045*ref)) & (pitch >= 23.5) & (pitch < 67.5)
    keys = np.where(valid, np.rint(pitch), 0).astype(int)
    # Suppress short octave glitches and passing pitches in slides.
    keys = np.median(np.lib.stride_tricks.sliding_window_view(np.pad(keys, 3), 7), axis=1)
    edges = np.flatnonzero(np.diff(np.r_[0, keys, 0]))
    threshold = max(np.percentile(flux, 94)*.65, np.median(flux)*2, .12*flux.max())
    attacks = np.flatnonzero((flux > threshold) & (flux > np.roll(flux, 1)) &
                             (flux >= np.roll(flux, -1)))
    # A decaying fundamental can leave only the second harmonic. Within
    # one pluck, carry the original register until evidence of a new attack.
    for a, b in zip(edges, edges[1:]):
        if a >= 6 and keys[a] and keys[a-1] and keys[a-6] == keys[a-1] and abs(keys[a]-keys[a-1]) == 12:
            if flux[max(0,a-4):a+5].max() < threshold and level[a:b].max() < 1.4*level[a-1]:
                keys[a:b] = keys[a-1]
    edges = np.flatnonzero(np.diff(np.r_[0, keys, 0]))
    notes = []
    for a, b in zip(edges, edges[1:]):
        if not keys[a] or b-a < 6:
            continue
        cuts = [a]
        for i in attacks[np.searchsorted(attacks, a+8):np.searchsorted(attacks, b-5)]:
            if i-cuts[-1] < 8 or flux[i] < max(flux[i-5:i+6]):
                continue
            if level[i:i+6].max() > 1.22*level[i-5:i+1].min() or flux[i] > threshold*2.5:
                cuts.append(i)
        for start, stop in zip(cuts, cuts[1:]+[b]):
            strength = float(level[start:stop].max()/ref)
            if strength < .085 or np.mean(confidence[start:stop]) < .65:
                continue
            key = int(keys[a])
            # A falling release often drifts through a neighbouring semitone.
            if (notes and stop-start <= 20 and start*HOP-notes[-1]["end"] < .025
                    and abs(key-notes[-1]["midi"]) <= 2 and start >= 6
                    and level[stop-1] < .75*level[start-5]
                    and level[start:stop].max() <= 1.1*level[start-6:start].max()):
                continue
            if notes and key == notes[-1]["midi"] and start*HOP-notes[-1]["end"] < .06 and start == a:
                notes[-1]["end"] = float(stop*HOP)
                continue
            notes.append(dict(start=float(start*HOP), end=float(stop*HOP), midi=key,
                              velocity=min(100, round(32+44*strength**.5))))
    return notes


def arrange(events, clock):
    if not events or not clock or not clock["bars"]:
        return None
    bars = clock["bars"]
    times = [t for bar in bars for t in bar["beats"][:-1]]+[bars[-1]["beats"][-1]]
    ticks = [bar["tick"]+j*bar["ticks"]/(len(bar["beats"])-1)
             for bar in bars for j in range(len(bar["beats"])-1)]
    ticks.append(bars[-1]["tick"]+bars[-1]["ticks"])
    # Sixteenths in simple time and two subdivisions per eighth in compound time.
    step = int(round((ticks[1]-ticks[0])/(6 if clock["meter"][1] == 8 else 4)))
    positions = np.interp([(n["start"], n["end"]) for n in events], times, ticks)
    notes = []
    for event, (start, stop) in zip(events, positions):
        at = int(round(start/step))*step
        if at >= ticks[-1] or stop <= ticks[0]:
            continue
        note = dict(event, tick=at, ticks=min(int(ticks[-1])-at, max(step, int(round(stop/step))*step-at)))
        if notes and at == notes[-1]["tick"]:
            if notes[-1]["velocity"] >= note["velocity"]:
                continue
            notes.pop()
        if notes:
            prev = notes[-1]
            prev["ticks"] = min(prev["ticks"], at-prev["tick"])
        notes.append(note)
    if not notes:
        return None
    tuning = list(STANDARD)
    tuning[0] = min(tuning[0], min(n["midi"] for n in notes))
    position = 3
    for index, n in enumerate(notes):
        if index and n["start"]-notes[index-1]["end"] > 1:
            position = 3
        choices = [(abs(fret-position)+.28*fret, i, fret) for i, base in enumerate(tuning)
                   for fret in [n["midi"]-base] if 0 <= fret <= 24]
        _, lane, fret = min(choices)
        n.update(string=4-lane, fret=fret)
        if fret:
            position = fret
    return dict(tuning=tuning, notes=notes)
