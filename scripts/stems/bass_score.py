"""Monophonic bass from an isolated 16 kHz stem, shared by mobile and Direct."""
import numpy as np

STANDARD = (28, 33, 38, 43)
HOP = .01


def bass_activity(mix, bass, rate):
    """Check the separator's output against the mix before relative note gating."""
    width = rate // 10
    count = min(len(mix), len(bass)) // width
    if not count:
        return False

    def power(samples):
        frames = samples[:count*width].reshape(count, -1)
        return np.einsum("ij,ij->i", frames, frames) / frames.shape[1]

    reference = power(mix)
    # Don't amplify separator noise in rests. Count locally audible frames
    # rather than diluting a short solo across the duration of the song.
    ratio = power(bass) / np.maximum(reference, max(1e-12, .01*reference.mean()))
    # A brief clear line (-30 dB), or sustained quiet playing (-40 dB).
    def sustained(floor, length):
        # Permit brief spaces between plucks, but don't pool unrelated leaks.
        active = np.flatnonzero(ratio >= floor)
        size = min(length, count)
        return bool(len(active) >= size and
                    np.any(active[size-1:]-active[:len(active)-size+1] < size*1.5))

    return sustained(.001, 3) or sustained(.0001, 10)


def _tuning(pitch, confidence, level, valid):
    # Average on the semitone circle so +49 and -49 cents stay neighbours.
    stable = valid & (confidence >= .90)
    if np.count_nonzero(stable) < 100:
        return 0.
    center = np.average(np.exp(2j*np.pi*pitch[stable]), weights=level[stable])
    offset = np.angle(center)/(2*np.pi)
    # Avoid shifting expressive bends or an ambiguous half-semitone.
    return offset if abs(center) >= .65 and .10 <= abs(offset) <= .45 else 0.


def _contour(audio):
    # Anti-alias before decimating. At 4 kHz a 100 ms window still covers
    # three cycles of C1. Bound FFT scratch space independently of song length.
    taps = np.arange(-24, 25)
    kernel = np.sinc(.18*taps)*np.hanning(len(taps))
    x = np.convolve(audio, (kernel/kernel.sum()).astype("f"), "same")[::4]
    x = np.pad(x, (200, 200))
    frames = np.lib.stride_tricks.as_strided(
        x, (1+(len(x)-400)//40, 400), (40*x.itemsize, x.itemsize), writeable=False)
    result = np.zeros((len(frames), 5))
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
        h = np.where(lag == 1, 0, h)
        fundamental = np.rint(800/(lag+shift)).astype(int).clip(1, 400)
        support = spectrum[row, fundamental]/np.maximum(spectrum.max(axis=1), 1e-12)
        # Repeated attacks on a held pitch need fresh upper partials.
        bands = np.sqrt(spectrum[:, :200])
        flux = np.maximum(0, np.diff(bands, axis=0, prepend=prior[None]))[:, 18:].sum(1)
        prior = bands[-1]
        result[offset:offset+len(block)] = np.column_stack((midi, h, level, flux, support))
    return result.T


def _pick_transients(audio, size, level):
    """Short-window string noise can reveal a reattack under a ringing low note."""
    x = np.pad(audio, (240, 240))
    frames = np.lib.stride_tricks.sliding_window_view(x, 480)[::160][:size]
    window = np.hanning(480).astype("f")
    energy = np.zeros(size)
    for start in range(0, len(frames), 256):
        block = frames[start:start+256]*window
        upper = np.fft.rfft(block, axis=1)[:, 30:120]
        energy[start:start+len(block)] = np.linalg.norm(upper, axis=1)
    floor = np.median(np.lib.stride_tricks.sliding_window_view(
        np.pad(energy, 15, mode="edge"), 31), axis=1)
    rise = energy-np.roll(energy, 3)
    rise[:3] = 0
    return (rise > 2*floor) & (rise > level) & (energy > 3*floor)


def _lower_partials(audio, start, stop, key):
    """Look for the fundamental AND odd harmonics absent from a pure octave."""
    if key < 36 or stop-start < 12:
        return False
    center = (start+stop)*80
    radius = min(1600, (stop-start)*80)
    y = audio[center-radius:center+radius]
    spectrum = abs(np.fft.rfft(y*np.hanning(len(y)), 4096))
    bin_hz = 16000/4096
    f0 = 440*2**((key-81)/12)
    bins = np.rint(f0*np.arange(1, 6)/bin_hz).astype(int)
    partials = spectrum[bins[:, None]+np.arange(-1, 2)].max(axis=1)
    scale = max(partials[1], partials[3])
    return partials[0] > .09*scale and max(partials[2], partials[4]) > .09*scale


def _recover_changes(notes, audio, level, ref, flux, threshold, tuning):
    """Check short unvoiced gaps for a resolved harmonic pair under the old string."""
    recovered = []
    for note in notes:
        if recovered:
            prev = recovered[-1]
            a, b = round(prev["end"]/HOP), round(note["start"]/HOP)
            if 9 <= b-a <= 32 and np.min(level[a:b]) > .085*ref:
                key = _gap_pitch(audio[160*a:160*b], tuning)
                if key == note["midi"]:
                    note["start"] = prev["end"]
                elif key == prev["midi"]:
                    prev["end"] = note["start"]
                elif key and np.any(flux[a-4:a+5] > threshold[a-4:a+5]):
                    recovered.append({"start": prev["end"], "end": note["start"],
                                      "midi": key, "velocity": min(100, round(
                                          32+44*np.sqrt(level[a:b].max()/ref)))})
        recovered.append(note)
    return recovered


def _gap_pitch(y, tuning=0.):
    # The strongest low peak can be the second harmonic. Require two
    # resolved peaks and a common tuning, not just energy in adjacent bins.
    v = abs(np.fft.rfft(y*np.hanning(len(y)), 8192))[:360]
    peaks = np.flatnonzero((v[1:-1] > v[:-2]) & (v[1:-1] >= v[2:]))+1
    peaks = peaks[(peaks >= 16) & (v[peaks] > .18*v.max())]
    if len(peaks) < 2:
        return None
    delta = (v[peaks+1]-v[peaks-1])/(2*(2*v[peaks]-v[peaks-1]-v[peaks+1]))
    midi = 69+12*np.log2((peaks+delta)*16000/(8192*440))-tuning
    strongest = peaks[v[peaks].argmax()]
    for i, p in enumerate(midi):
        if not 23.5 <= p < 67.5:
            continue
        for j in np.flatnonzero(abs(midi-p-12) < .45):
            if strongest in (peaks[i], peaks[j]) and v[peaks[i]] > .3*v.max():
                return round(float((p+2*(midi[j]-12))/3))
    return None


def detect(audio):
    if audio is None or len(audio) < 1600 or not np.any(audio):
        return []
    pitch, confidence, level, flux, support = _contour(audio)
    ref = np.percentile(level, 98)
    if ref < 1e-9:
        return []
    valid = (confidence >= .60) & (level > .045*ref) & (pitch >= 23.5) & (pitch < 67.5)
    tuning = _tuning(pitch, confidence, level, valid)
    keys = np.where(valid, np.rint(pitch-tuning), 0).astype(int)
    # Suppress short octave glitches and passing pitches in slides.
    keys = np.median(np.lib.stride_tricks.sliding_window_view(np.pad(keys, 3), 7), axis=1)
    edges = np.flatnonzero(np.diff(np.r_[0, keys, 0]))
    # Compare transients to their local background. A single loud pick
    # elsewhere in the song should not mask quieter repeated plucks.
    background = np.median(np.lib.stride_tricks.sliding_window_view(
        np.pad(flux, 25, mode="edge"), 51), axis=1)
    if not valid.any():
        return []
    # Flux uses square-root magnitudes. Scale its floor the same way so
    # tiny spectral ripples in a steady vibrating string are ignored.
    threshold = np.maximum(1.5*background, .25*np.percentile(flux[valid], 90))
    threshold = np.maximum(threshold, 2*np.sqrt(level))
    pick = _pick_transients(audio, len(level), level)
    nearby_pick = np.lib.stride_tricks.sliding_window_view(np.pad(pick, (1, 5)), 7).any(1)
    attacks = np.flatnonzero(((flux > threshold) | (nearby_pick & (flux > background))) &
                             (flux > np.roll(flux, 1)) &
                             (flux >= np.roll(flux, -1)))
    # A decaying fundamental can leave only the second harmonic. Within
    # one pluck, carry the original register until evidence of a new attack.
    for a, b in zip(edges, edges[1:]):
        if not (a >= 6 and keys[a] and keys[a-1] and keys[a-6] == keys[a-1]
                and keys[a]-keys[a-1] == 12):
            continue
        fading = (level[b-1] < .5*level[a-1] and level[a:b].max() <= level[a-1]
                  and not pick[a-3:a+4].any())
        if fading or _lower_partials(audio, a, b, keys[a]+tuning):
            keys[a:b] = keys[a-1]
    edges = np.flatnonzero(np.diff(np.r_[0, keys, 0]))
    notes = []
    for a, b in zip(edges, edges[1:]):
        if not keys[a] or b-a < 6:
            continue
        # Two notes overlapping during a change can briefly produce a
        # common period with no corresponding fundamental in the recording.
        if b-a < 14 and np.median(support[a:b]) < .08:
            continue
        cuts = [a]
        for i in attacks[np.searchsorted(attacks, a+8):np.searchsorted(attacks, b-5)]:
            if i-cuts[-1] < 8 or flux[i] < max(flux[i-5:i+6]):
                continue
            # Abrupt damping produces broadband flux but no renewed sustain.
            if level[i+5] < .5*level[i] and np.all(np.diff(level[i:i+6]) <= 0):
                continue
            # A new pluck can disrupt periodicity even when compressed.
            # Require recovery, so a noisy tail cannot trigger on its own.
            stable = min(confidence[i-7:i-3].max(), confidence[i+3:i+6].max())
            disruption = stable-confidence[i-2:i+3].min()
            if (nearby_pick[i] or level[i:i+6].max() > 1.22*level[i-5:i+1].min()
                    or disruption > .045 or flux[i] > threshold[i]*2.5):
                cuts.append(i)
        for start, stop in zip(cuts, cuts[1:]+[b]):
            strength = float(level[start:stop].max()/ref)
            if strength < .085 or np.mean(confidence[start:stop]) < .65:
                continue
            key = int(keys[a])
            # A falling release often drifts through a neighbouring semitone.
            if (notes and stop-start <= 20 and start*HOP-notes[-1]["end"] < .025
                    and 0 < abs(key-notes[-1]["midi"]) <= 2 and start >= 6
                    and not pick[start-3:start+4].any()
                    and level[stop-1] < .75*level[start-5]
                    and level[start:stop].max() <= 1.1*level[start-6:start].max()):
                continue
            if notes and key == notes[-1]["midi"] and start == a:
                last = round(notes[-1]["end"]/HOP)
                if start-last <= 6:
                    # A pluck can briefly obscure pitch without silence.
                    window = slice(max(0, last-2), start+3)
                    if not np.any(flux[window] > threshold[window]):
                        notes[-1]["end"] = float(stop*HOP)
                        continue
                    if level[last:start+1].min() > .045*ref:
                        notes[-1]["end"] = float(start*HOP)
            notes.append(dict(start=float(start*HOP), end=float(stop*HOP), midi=key,
                              velocity=min(100, round(32+44*strength**.5))))
    return _recover_changes(notes, audio, level, ref, flux, threshold, tuning)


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
