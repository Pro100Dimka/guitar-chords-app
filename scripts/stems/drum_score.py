"""Percussion from the separator's existing 16 kHz stem and final beat clock."""
from collections import defaultdict

import numpy as np

# Same bottom-to-top lanes as src/components/tablature-drums.ts.
KIT = (("kick", 36, "F4"), ("snare", 38, "C5"), ("snareSoft", 38, "D5"),
       ("hat", 42, "G5"), ("hatOpen", 46, "A5"), ("cymbal", 49, "B5"))
RATE = 16000
HOP = 80


def envelopes(audio):
    """5 ms frames. Limit working memory independently of song length."""
    window = np.hanning(512).astype("f")
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(audio, 256), 512)[::HOP]
    bands = np.empty((len(frames), 5), "f")
    for start in range(0, len(frames), 512):
        block = frames[start:start+512]
        power = np.abs(np.fft.rfft(block*window))**2
        # Sub, drum body, mids, snare wires, metallic transients.
        summed = np.add.reduceat(power, [1, 5, 12, 38, 134], axis=1)
        bands[start:start+len(block)] = np.sqrt(summed)/157
    return bands.T


def peaks(signal, spacing):
    """Positive attack against the preceding 30 ms, ignoring ringing tails."""
    prior = np.pad(signal, (7, 0))
    base = (prior[:-7]+prior[1:-6]+prior[2:-5])/3
    rise = signal-base
    ref = max(.001, np.percentile(rise, 99.5), .18*rise.max())
    candidates = np.flatnonzero((rise > .06*ref) & (rise > .42*signal)
                                & (rise >= np.r_[0, rise[:-1]]) & (rise > np.r_[rise[1:], 0]))
    blocked = np.zeros(len(signal), bool)
    for i in candidates[np.argsort(-rise[candidates])]:
        if not blocked[i]:
            blocked[max(0, i-spacing+1):i+spacing] = True
            yield int(i), float(rise[i]/ref)


def detect(audio):
    bands = envelopes(audio)
    level = np.sqrt((bands*bands).sum(axis=0))
    if np.percentile(level, 20) >= .6*level.max():
        return []
    low, body, mid, noise, top = bands
    attacks = []
    for lane, band in ((0, low), (1, np.sqrt(body*noise)), (3, top)):
        for i, strength in peaks(band, 13 if lane == 0 else 10):
            a = max(0, i-4)
            b = i+5
            k, s, m, n, h = (v[a:b].max() for v in (low, body, mid, noise, top))
            decay = slice(i+5, i+14)
            sustain = low[decay].mean() if i+5 < len(low) else 0
            ring = body[decay].mean() if i+5 < len(body) else 0
            if lane == 0:
                if k < max(.001, .55*m) or max(s, m, n) < .035*k:
                    continue
                if k < .85*s and sustain < max(.45*k, 1.2*ring):
                    continue
            elif lane == 1:
                if n < max(.0006, .08*s, .3*h) or s < .23*n or m < .12*n:
                    continue
                # A kick's beater also produces a short broadband click.
                # Require residual snare energy after a dominant low attack.
                if k > s and ring < .21*k:
                    continue
            elif h < max(.0004, .58*n, .07*m):
                continue
            elif s > 1.4*n and ring > .25*n and h < 1.45*n and k < s:
                # Broadband snare wires alone are not another hi-hat.
                continue
            # Backtrack from the peak to the leading edge, including sample zero.
            j = i
            while j > max(0, i-6) and band[j-1] > .32*band[i]:
                j -= 1
            at = max(0., (j+1)*HOP/RATE if j else 0.)
            voice = lane
            if lane == 3:
                tail = top[i+14:i+26]
                if len(tail) and np.median(tail) > .32*top[i]:
                    long = top[i+33:i+56]
                    voice = 5 if (strength > .7 and len(long) and
                                  np.median(long) > .25*top[i]) else 4
            attacks.append((at, voice, strength))
    return sorted(attacks)


def align(attacks, clock):
    """Select subdivisions per pulse, never move the shared clock."""
    unit = clock["pulseTicks"]
    bars = clock["bars"]
    times = [t for bar in bars for t in bar["beats"][:-1]] + [bars[-1]["beats"][-1]]
    pulses = defaultdict(list)
    times = np.asarray(times)
    starts = np.array([bar["tick"] for bar in bars])
    anchor = -1.
    for at, lane, strength in attacks:
        # Different bands peak a few frames apart on the same stroke.
        if at-anchor > .025:
            anchor = at
        if times[0]-.06 <= anchor < times[-1]:
            pulse = max(0, int(times.searchsorted(anchor, side="right"))-1)
            phase = max(0., (anchor-times[pulse])/(times[pulse+1]-times[pulse]))
            pulses[pulse].append((phase, at, lane, strength))
    end = int(starts[-1])+bars[-1]["ticks"]
    best = {}
    for pulse, events in pulses.items():
        # Prefer sixteenths, unless the actual onsets support triplets or rolls.
        def error(steps):
            return sum(min(1, strength)*abs(f-round(f*steps)/steps)
                       for f, _, _, strength in events)/sum(min(1, e[3]) for e in events)
        steps = (6 if unit == 720 else
                 min((4, 3, 6, 8), key=lambda n: error(n)+{4: 0, 3: .018, 6: .03, 8: .04}[n]))
        for phase, at, lane, strength in events:
            tick = pulse*unit+round(phase*steps)*(unit//steps)
            key = (tick, min(3, lane))
            if tick < end and (key not in best or strength > best[key][2]):
                best[key] = at, lane, strength

    # Same lane and position in nearby bars support a quieter real transient.
    # Never synthesize a missing beat from a pattern alone.
    patterns = defaultdict(set)
    for (tick, family), (_, _, strength) in best.items():
        if strength >= .22:
            bar = int(starts.searchsorted(tick, side="right"))-1
            patterns[bar].add((family, tick-starts[bar]))
    hits = []
    for (tick, family), (at, lane, strength) in sorted(best.items()):
        bar = int(starts.searchsorted(tick, side="right"))-1
        if strength < .2:
            position = family, tick-starts[bar]
            pattern = patterns[bar]
            matches = 0
            for j in range(max(0, bar-4), min(len(bars), bar+5)):
                other = patterns[j]
                if (position in other and bars[bar]["ticks"] == bars[j]["ticks"]
                        and pattern and len(pattern & other)*2 >= len(pattern)):
                    matches += 1
            if matches < 2:
                continue
        velocity = min(127, round(112*strength**.55))
        if lane == 1 and velocity < 60:
            lane = 2
        hits.append(dict(tick=tick, lane=lane, velocity=velocity, start=at))
    next_tick = end
    for i in range(len(hits)-1, -1, -1):
        tick = hits[i]["tick"]
        if i+1 < len(hits) and hits[i+1]["tick"] != tick:
            next_tick = hits[i+1]["tick"]
        hits[i]["ticks"] = min(120, next_tick-tick, unit-tick%unit)
    return hits


def attach(score, audio):
    if audio is None or not score["clock"] or abs(len(audio)-RATE*score["duration"]) > 2:
        return
    hits = align(detect(audio), score["clock"])
    if hits:
        score["drums"] = hits
