"""Acoustic hypotheses and bounded search over six-string playing positions."""
from collections import defaultdict
from functools import lru_cache

import numpy as np

STANDARD = (40, 45, 50, 55, 59, 64)
RATE = 16000
PICK_WINDOW = np.hanning(1600)
PICK_WINDOW.flags.writeable = False


@lru_cache(maxsize=48)
def _attack_basis(midi):
    freq = 440*2**((midi-69)/12)
    return np.hanning(1024)*np.exp(-2j*np.pi*freq*np.arange(1024)/RATE)


@lru_cache(maxsize=16)
def _reset_basis(midi, size):
    freq = 440*2**((midi-69)/12)
    return np.hanning(size), np.exp(-2j*np.pi*freq*np.arange(4*size)/RATE).reshape(4, size)


def candidates(audio, frames, stereo=None):
    times = frames[:, 0]
    notes, attacks = frames[:, 1:89], frames[:, 89:]
    # A pitch-specific onset must also develop a sustained pitch ridge.
    peaks = ((attacks[1:-1] >= .32) & (attacks[1:-1] > attacks[:-2]) &
             (attacks[1:-1] >= attacks[2:]))
    if len(times) < 3:
        return []
    initial = (attacks[0] >= .65) & (attacks[0] > attacks[1])
    rows, pitches = np.nonzero(np.vstack((initial, peaks))[:, 13:68])
    events = []
    recent = {}
    for index, pitch in zip(rows.tolist(), pitches.tolist()):
        i, k = index, pitch+13
        # Keep the crest of an onset, before testing pitch support. A
        # shallow precursor can otherwise lock out the real pick.
        if attacks[i, k] < attacks[i:i+6, k].max():
            continue
        ridge = notes[i:i+7, k]
        if len(ridge) < 3 or ridge.max() < .37 or np.count_nonzero(ridge > .29) < 3:
            continue
        start, midi = float(times[i]), k+21
        onset = float(attacks[i, k])
        level = float(ridge.max())
        before = float(notes[max(0, i-6):i, k].min()) if i else 0
        rise = level-before
        if rise < .13 and onset < .62:
            continue
        # Check growth at the fundamental, not broadband flux from the
        # neighboring string. This also works at very low absolute levels.
        pos = round(start*RATE)
        size = 1024
        if pos < size or pos+size > len(audio):
            block = np.pad(audio[max(0,pos-size):pos+size],
                           (max(0,size-pos), max(0,pos+size-len(audio))))
        else:
            block = audio[pos-size:pos+size]
        old, new = abs(block.reshape(2, size) @ _attack_basis(midi))
        gain = float(new/(old+1e-7))
        dt = start-recent.get(midi, -float("inf"))
        if dt < .068 or (dt < .15 and onset < .52):
            continue
        uncertain = ((midi in recent and rise < .17 and gain < 1.35)
                     or (gain < 1.1 and (rise < .18 or onset < .55)))
        reset = (uncertain and dt >= .12 and onset >= .67 and level >= .6
                 and phase_reset(audio, midi, start))
        if uncertain and not reset and not (dt >= .15 and onset >= .7 and level >= .65 and
                                            rearticulated(audio, midi, start)):
            continue
        strength = .53*level+.34*onset+.13*min(1., gain/2)
        if strength < .455 or (level < .45 and onset < .48):
            continue
        recent[midi] = start
        events.append(dict(start=start, midi=midi, strength=strength, frame=i,
                           onset=onset, level=level, rise=rise, gain=gain))
        if reset:
            events[-1]["phaseReset"] = True
    picks = verify_attacks(audio, recurring_picks(audio, frames, events))
    picks = chord_repeats(audio, frames, coupled_octaves(audio, picks))
    return strum_support(audio, frames, check_picking(audio, frames, picks), stereo)


def group(events, width=.039):
    groups = []
    for e in events:
        if (not groups or e["start"]-groups[-1][0]["start"] > width or
                ("string" in e and any(e["string"] == n["string"] for n in groups[-1]))):
            groups.append([])
        groups[-1].append(e)
    return groups


@lru_cache(maxsize=32)
def _partial_basis(midi):
    f = 440*2**((midi-69)/12)
    phase = -2j*np.pi*f*np.arange(1600)/RATE
    basis = np.exp(np.arange(1,6)[:, None]*phase)*PICK_WINDOW
    basis.flags.writeable = False
    return basis


def partials(audio, midi, t):
    # Compare partial growth over 100 ms, including odd harmonics that
    # distinguish the lower pitch from a sounding octave above it.
    i = round(t*RATE)
    if i < 1600 or i+1600 > len(audio):
        return np.zeros(5)
    basis = _partial_basis(midi)
    before, after = abs(audio[i-1600:i+1600].reshape(2,-1)@basis.T)
    return np.maximum(0, after-before)


def picking_cycles(times, i, *, centered):
    """Find repeated periods on the local attack clock, independent of meter."""
    # Require an intervening pick and three independent repetitions. Bound
    # the search by acoustic time, not by the number of strings in a figure.
    remaining = len(times) - 1 - i
    limit = min(i, remaining // 2) if centered else remaining // 3
    for stride in range(2, limit + 1):
        if times[i+stride] - times[i] > 1.5:
            break
        first = i-stride if centered else i
        last = i+2*stride if centered else i+3*stride
        gaps = [times[j+stride]-times[j] for j in range(first, last, stride)]
        if min(gaps) <= 0 or max(gaps) > min(1.5, 1.14*min(gaps)):
            continue
        if centered:
            yield first, i+stride, last
        else:
            yield i+stride, i+2*stride, last
            # Allow one ambiguous first cycle if the next one is also regular.
            if last+stride < len(times):
                gaps.append(times[last+stride]-times[last])
                if max(gaps) <= min(1.5, 1.14*min(gaps)):
                    yield i+2*stride, last, last+stride


def forward_bass_pick(audio, frames, groups, times, i, event):
    """Recover a weak bass from subsequent cycles at a picking-pattern change."""
    if event["level"] >= .65 or event["onset"] >= .7:
        return event
    for refs in picking_cycles(times, i, centered=False):
        if any(len(groups[j]) != 1 for j in refs):
            continue
        notes = [groups[j][0] for j in refs]
        low = notes[0]["midi"]
        if event["midi"]-low < 7 or any(n["midi"] != low or n["onset"] < .5 for n in notes):
            continue
        k = event["frame"]
        onset = float(frames[max(0,k-3):k+4,68+low].max())
        if onset < .28:
            continue
        bass = partials(audio, low, times[i])
        high = partials(audio, event["midi"], times[i])
        # A continuing upper string alone cannot renew both the fundamental
        # and multiple bass partials. Protect a distinct plucked upper note.
        if (high[0] > 0 and high[1] < .30*high[0] and max(high[2:]) < .12*high[0]
                and bass[0] > .10*high[0] and bass[1] > .25*high[0]
                and max(bass[2:4]) > .10*high[0]):
            return dict(event, midi=low, onset=onset, recovered=True,
                        level=float(frames[k:k+7,low-20].max()),
                        gain=1., rise=0., strength=.54)
    return event


def recurring_picks(audio, frames, events):
    """Check locally repeated picking cycles, without projecting a score."""
    groups = group(events)
    times = [g[0]["start"] for g in groups]
    result = []
    for i, batch in enumerate(groups):
        t = times[i]
        nearby = groups[max(0,i-6):i+7]
        # Avoid simplifying strummed or densely polyphonic passages.
        if len(nearby) < 5 or sum(len(g)>2 for g in nearby) > len(nearby)//3:
            result.extend(batch)
            continue
        candidates = list(batch)
        if i+1 < len(groups) and times[i+1]-t < .3 and len(batch)>1:
            for e in batch:
                if e["onset"] > .56:
                    continue
                if any(v["midi"] == e["midi"] and v["strength"] > e["strength"]+.2
                       for v in groups[i+1]):
                    p = partials(audio, e["midi"], t)
                    if p[0] and p[1:].max() < .2*p[0]:
                        candidates.remove(e)
        if len(candidates) > 1:
            best = max(candidates, key=lambda e:e["strength"])
            for e in candidates.copy():
                if best["strength"] > e["strength"]+.15 and e["level"] < .6:
                    # Reject an isolated resonance without independent
                    # upper partials when the other pick explains them.
                    p = partials(audio, e["midi"], t)
                    ratio = 2**((best["midi"]-e["midi"])/12)
                    indices = np.arange(2,6)/ratio
                    independent = abs(indices-np.rint(indices)) > .08*indices
                    # Partials coinciding with an already ringing note
                    # cannot confirm a new attack on another string.
                    for earlier in groups[max(0,i-3):i]:
                        for other in earlier:
                            if other["level"] > .7 and t-other["start"] < .75:
                                ratio = 2**((other["midi"]-e["midi"])/12)
                                independent &= abs(np.arange(2,6)-ratio) > .06
                    if p[0] and not np.any(p[1:][independent] > .25*p[0]):
                        candidates.remove(e)
        # A missing weak bass attack can have little neural support. Require
        # three matching neighbors in a regular cycle AND new partials here.
        if len(candidates) == 1 and candidates[0]["level"] < .49:
            for neighbors in picking_cycles(times, i, centered=True):
                low = [min(n["midi"] for n in groups[j]) for j in neighbors]
                e = candidates[0]
                if len(set(low)) != 1 or low[0] >= e["midi"]:
                    continue
                p = partials(audio, low[0],t)
                q = partials(audio, e["midi"],t)
                k = e["frame"]
                onset = float(frames[max(0,k-3):k+4,68+low[0]].max())
                if (onset >= .28 and p[0] > 0 and min(p[1],p[3]) > .15*q[0]
                        and p[1]+p[3] > .5*q[0] and q[2] < .12*q[0]):
                    candidates = [dict(e, midi=low[0], onset=onset, recovered=True,
                                       level=float(frames[k:k+7,low[0]-20].max()),
                                       gain=1., rise=0., strength=.54)]
                    break
        if len(batch) == len(candidates) == 1 and not candidates[0].get("recovered"):
            candidates[0] = forward_bass_pick(audio, frames, groups, times, i, candidates[0])
        result.extend(candidates)
    return result


def phase_reset(audio, midi, start):
    """A new pick can reset phase even when its energy stays constant."""
    pos = round(start*RATE)
    size = 640
    if pos < 2*size or pos+2*size > len(audio):
        return False
    window, basis = _reset_basis(midi, size)
    wave = audio[pos-2*size:pos+2*size].reshape(4, size)*window
    z = (wave*basis).sum(axis=1)
    peaks = abs(np.fft.rfft(wave[1:3])).max(axis=1)
    if np.any(abs(z[1:3]) <= .3*peaks):
        return False
    # Compare with phase drift on both sides to reject ordinary detuning.
    steps = z[1:]*z[:-1].conj()
    jump = abs(np.angle(steps[1]*steps[::2].conj()))
    return bool(jump.min() > .85 and jump.mean() > 1.15)


def rearticulated(audio, midi, start):
    pos = round(start*RATE)
    segment = audio[pos:pos+1600]
    if len(segment) != 1600:
        return False
    peak = abs(np.fft.rfft(segment*PICK_WINDOW)).max()
    return peak > 0 and np.count_nonzero(partials(audio, midi, start) > .14*peak) >= 2


def check_picking(audio, frames, events):
    """Test weak coincident ridges within a steady single-string pattern."""
    groups = group(events, .075)
    kept = []
    for i, batch in enumerate(groups):
        if len(batch) == 1:
            kept.extend(batch)
            continue
        near = groups[max(0,i-10):i+11]
        gaps = np.diff([g[0]["start"] for g in near])
        if len(gaps) < 6 or sum(len(g)==1 for g in near) < .55*len(near):
            kept.extend(batch)
            continue
        step = np.median(gaps)
        if not .12 < step < .46 or np.mean(abs(gaps-step) < .24*step) < .6:
            kept.extend(batch)
            continue
        growth = [partials(audio, e["midi"], e["start"]) for e in batch]
        masses = [p.sum() for p in growth]
        scale = max(masses) or 1.
        scores = [e["strength"]+.12*m/scale for e,m in zip(batch,masses)]
        best = max(scores)
        for e, score, p in zip(batch, scores, growth):
            if (score+.11 < best and e["strength"] < .72 and e["rise"] < .31 and p.sum() < .65*scale
                    and p[0] < .28*scale and np.count_nonzero(p > .12*scale) < 2):
                continue
            # A fleeting low-level ridge does not establish a second
            # string when it disappears before the next regular pick.
            if (score+.06 < best and e["level"] < .56 and
                    release(frames, e)-e["start"] < .92*step and
                    not any(n["midi"] == e["midi"] for g in near if g is not batch for n in g)):
                continue
            kept.append(e)
    return kept


@lru_cache(maxsize=16)
def _stereo_basis(pitch):
    freq = 440*2**((pitch-69)/12)
    phase = -2j*np.pi*freq*np.arange(1600)/RATE
    return np.exp(np.array([.5, 1., 2., 3.])[:, None]*phase)*PICK_WINDOW


def spatial_octave(stereo, pitch, start):
    """Check whether the upper pitch has a different stereo image from its bass."""
    pos = round(start*RATE)
    if stereo is None or pos < 1600 or pos+1600 > len(stereo):
        return False
    basis = _stereo_basis(pitch)
    before, after = basis @ stereo[pos-1600:pos+1600].reshape(2,1600,2)
    power = np.linalg.norm(after, axis=1)
    if power[0] < .1*power.max() or power[0] < 1e-7:
        return False
    growth = power-np.linalg.norm(before, axis=1)
    # Normalized determinant is invariant to gain and common phase.
    det = abs(after[0,0]*after[1:,1]-after[0,1]*after[1:,0])
    return bool(np.any((growth[1:] > .18*power.max()) &
                       (det > .35*power[0]*power[1:])))


def strum_support(audio, frames, events, stereo=None):
    """Revisit underrepresented strings only in sustained polyphonic runs."""
    groups = group(events, .075)
    # The onset head starts at column 89 and its first bin is MIDI 21.
    lowest, highest = 34, 88
    attacks = frames[:, 89+lowest-21:89+highest-21+1]
    # Non-overlapping strike windows prevent counting one peak twice.
    windows = []
    for i, batch in enumerate(groups):
        k = batch[0]["frame"]
        left = max(1, k-3)
        right = k+5
        if i:
            left = max(left, (groups[i-1][0]["frame"]+k+1)//2)
        if i+1 < len(groups):
            right = min(right, (groups[i+1][0]["frame"]+k+1)//2)
        windows.append((left, attacks[left:right]))
    added = []
    last = {}
    for i, batch in enumerate(groups):
        t = batch[0]["start"]
        indices = [j for j in range(max(0,i-9), min(len(groups),i+10))
                   if abs(groups[j][0]["start"]-t) < 1.75]
        near = [groups[j] for j in indices]
        if len(near) < 5 or sum(len(g) >= 2 for g in near) < .5*len(near):
            continue
        left, local = windows[i]
        if len(local) < 4:
            continue
        evidence = np.array([windows[j][1].max(0) for j in indices])
        repeated = (evidence >= .5).sum(0)
        onset = local.max(0)
        if np.count_nonzero(onset >= .55) < 3:
            continue
        active = {e["midi"] for e in batch}
        # Any sustained tone in the chord can be doubled. Don't assume
        # the lowest pitch is the root or require a particular chord shape.
        k = batch[0]["frame"]
        levels = frames[max(0,k-60):k+60,1:89].mean(0)
        anchors = {m for m in range(lowest, highest-11) if levels[m-21] > .28}
        # A second stable voice must span at least half of the octave.
        # This guards against treating a close cluster as a full grip.
        octaves = {m+12 for m in anchors for middle in anchors
                   if m+6 <= middle < m+12 and active & {m, middle, middle+12}}
        supported = (repeated >= 3) & (onset >= .54)
        for pitch in octaves:
            if onset[pitch-lowest] >= .42:
                supported[pitch-lowest] = True
        for index in np.flatnonzero(supported).tolist():
            pitch = index+lowest
            if (pitch > max(active)+12 or pitch < min(active)-12 or pitch in active
                    or t-last.get(pitch, -1.) < .15):
                continue
            if any(e["midi"] == pitch and abs(e["start"]-t) < .14 for g in near for e in g):
                continue
            j = left+int(local[:,index].argmax())
            if j+7 >= len(frames) or frames[j-1:j+2,pitch+68].max() > onset[index]:
                continue
            inner = pitch in octaves and spatial_octave(stereo, pitch, float(frames[j,0]))
            if not inner and (repeated[index] < 3 or onset[index] < .54):
                continue
            level = float(frames[j:j+7,pitch-20].max())
            # Require a persistent ridge or strong consensus in the surrounding strokes.
            if level < .23 or (not inner and level < .36 and repeated[index] < .45*len(near)):
                continue
            start = float(frames[j,0])
            pos = round(start*RATE)
            if pos+1600 > len(audio):
                continue
            growth = partials(audio, pitch, start)
            peak = abs(np.fft.rfft(audio[pos:pos+1600]*PICK_WINDOW)).max()
            if peak <= 0 or growth.max() < .18*peak or growth.sum() < .32*peak:
                continue
            if not inner and any(pitch-bass in (12, 19, 24, 28, 31) for bass in active) and (
                    level < .42 or growth[1:].max() < .2*peak):
                continue
            last[pitch] = start
            added.append(dict(start=start, midi=pitch, frame=j, level=level,
                              onset=float(onset[index]), strength=.38*level+.42*float(onset[index])+.16,
                              gain=1., rise=level-float(frames[max(0,j-6):j,pitch-20].min()),
                              strumSupport=True, innerOctave=inner, recovered=True))
    return sorted(events+added, key=lambda e: e["start"])


def chord_repeats(audio, frames, events):
    """Recheck quieter strings of recurring grips in polyphonic passages."""
    groups = group(events, .075)
    extra = []
    last = {}
    for i, batch in enumerate(groups):
        if len(batch) < 2:
            continue
        t = batch[0]["start"]
        nearby = [g for g in groups[max(0,i-8):i+9] if abs(g[0]["start"]-t) < 2.]
        if sum(len(g) >= 2 for g in nearby) < len(nearby)*.55:
            continue
        active = {e["midi"] for e in batch}
        support = defaultdict(int)
        for g in nearby:
            pitches = {e["midi"] for e in g}
            if pitches & active:
                for pitch in pitches-active:
                    support[pitch] += 1
        for pitch, count in support.items():
            if count < 2 or t-last.get(pitch, -1.) < .15:
                continue
            if any(e["midi"] == pitch and abs(e["start"]-t) < .13
                   for g in nearby for e in g):
                continue
            k = batch[0]["frame"]
            left = max(1, k-3)
            onset = frames[left:k+5, pitch+68]
            if not len(onset) or onset.max() < .60:
                continue
            j = left+int(onset.argmax())
            if j+7 >= len(frames) or frames[j-1:j+2, pitch+68].max() > onset.max():
                continue
            level = float(frames[j:j+7, pitch-20].max())
            if level < .34:
                continue
            start = float(frames[j, 0])
            growth = partials(audio, pitch, start)
            pos = round(start*RATE)
            if pos+1600 > len(audio):
                continue
            peak = abs(np.fft.rfft(audio[pos:pos+1600]*PICK_WINDOW)).max()
            # A harmonic shared with the current chord is insufficient.
            hz = 440*2**((pitch-69)/12)*np.arange(1, 6)
            unique = growth.copy()
            for other in active:
                freq = 440*2**((other-69)/12)
                unique[abs(hz-freq*np.maximum(1, np.rint(hz/freq))) < 16] = 0
            if unique.max() < .12*peak:
                continue
            if peak <= 0 or growth.max() < .21*peak or growth.sum() < .4*peak:
                continue
            last[pitch] = start
            extra.append(dict(start=start, midi=pitch, frame=j, level=level,
                              onset=float(onset.max()), strength=.5*level+.4*float(onset.max())+.08,
                              gain=1., rise=level-float(frames[max(0,j-6):j,pitch-20].min()),
                              recovered=True))
    return sorted(events+extra, key=lambda e: e["start"])


def coupled_octaves(audio, events):
    """Find upper ridges locked to a bass attack throughout the recording."""
    batches = group(events, .06)
    counts = defaultdict(int)
    pairs = defaultdict(list)
    for batch in batches:
        pitches = {e["midi"]: e for e in batch}
        for pitch, e in pitches.items():
            counts[pitch] += 1
            if pitch-12 in pitches and len(batch) <= 3:
                pairs[pitch].append((pitches[pitch-12], e))
    reject = set()
    for pitch, hits in pairs.items():
        if len(hits) < 4 or len(hits) < .8*counts[pitch]:
            continue
        for low, high in hits:
            if low["strength"] < high["strength"]-.1:
                continue
            p = partials(audio, low["midi"], low["start"])
            q = partials(audio, pitch, high["start"])
            if p[::2].sum() > .25*q[0] and q[1:].max() < .24*q[0]:
                reject.add((high["frame"], pitch))
    # A transient two octaves above a stronger low string can be its
    # fourth partial. Check whether it also occurs without that bass.
    for i, batch in enumerate(batches):
        for high in batch:
            pitch = high["midi"]
            if high["strength"] >= .75 or not any(
                    pitch-low["midi"] in (24, 28, 31, 36)
                    and low["strength"] > high["strength"] for low in batch):
                continue
            if any(e["midi"] == pitch and abs(e["start"]-high["start"]) < 1.5
                   for g in batches[max(0,i-20):i+21] if g is not batch for e in g):
                continue
            growth = partials(audio, pitch, high["start"])
            if growth[1:].max() <= .4*growth[0]:
                reject.add((high["frame"], pitch))
    return [e for e in events if (e["frame"], e["midi"]) not in reject]


def verify_attacks(audio, events):
    """Check competing strings and re-plucks against growing partials."""
    batches = group(events)
    result = []
    for i, batch in enumerate(batches):
        near = batches[max(0, i-6):i+7]
        sparse = len(near) >= 5 and sum(len(g) == 1 for g in near) >= len(near)/2
        regular = False
        if sparse and len(batch) > 1:
            gaps = np.diff([g[0]["start"] for g in near])
            step = np.median(gaps)
            regular = .105 < step < .46 and np.mean(abs(gaps-step) < .22*step) >= .6
        strongest = max(batch, key=lambda e: e["strength"])
        lead = max(batch, key=lambda e: e["rise"] + .5*e["onset"])
        for e in batch:
            if e.get("recovered"):
                result.append(e)
                continue
            competing = len(batch) > 1 and lead is not e
            weak = e["gain"] < 1.1 and e["rise"] < .28
            if weak or competing or (regular and e is not strongest):
                growth = partials(audio, e["midi"], e["start"])
                # A low note's even partials can all come from its octave.
                # Discount bins within one analysis lobe of a stronger pick.
                if competing:
                    f = 440*2**((e["midi"]-69)/12)
                    other = 440*2**((lead["midi"]-69)/12)
                    hz = np.arange(1, 6)*f
                    shared = abs(hz-other*np.maximum(1, np.rint(hz/other))) < 16
                    growth[shared] = 0
                    if sparse and e["rise"] < .29 and lead["rise"] > e["rise"]+.12:
                        primary = partials(audio, lead["midi"], lead["start"]).sum()
                        if growth.sum() < .35*primary:
                            continue
                if (regular and e is not strongest and e["rise"] < .30 and
                        e["strength"]+.1 < strongest["strength"]):
                    power = partials(audio, strongest["midi"], strongest["start"]).sum()
                    if (growth.sum() < .55*power or growth[0] < .06*power) and (
                            np.count_nonzero(growth > .12*power) < 2):
                        continue
                if weak and e["onset"] >= .62:
                    if (competing and lead["midi"] == e["midi"]+12 and
                            e["level"] > lead["level"]+.12 and
                            growth[2] > .4*partials(audio, lead["midi"], lead["start"])[0]
                            and growth[2] > 0):
                        e["partialAttack"] = True
                    # Resolve disagreement with the short fundamental window
                    # only with independent acoustic support.
                    pos = round(e["start"]*RATE)
                    segment = audio[pos:pos+1600]
                    if len(segment) == 1600:
                        peak = abs(np.fft.rfft(segment*PICK_WINDOW)).max()
                        if peak > 0 and (growth[0] > .45*peak or
                                         np.count_nonzero(growth > .18*peak) >= 2):
                            e["partialAttack"] = True
            result.append(e)
    return result


def tuning_options(events):
    # Capo and a raised tuning can be acoustically equivalent. Keep runners-up.
    if not events:
        return [dict(tuning=list(STANDARD), capo=0, cost=0.)]
    counts = defaultdict(float)
    for e in events:
        counts[e["midi"]] += e["strength"]**2
    tunings = [tuple(n+d for n in STANDARD) for d in range(-5, 1)]
    tunings += [tuple([38+d]+[n+d for n in STANDARD[1:]]) for d in range(-3, 1)]
    tunings += [(38,45,50,55,57,62), (38,43,50,55,59,62), (38,45,50,54,57,62)]
    options = []
    for base in tunings:
        for capo in range(0, 13):
            opened = tuple(t+capo for t in base)
            cost = 0.
            for midi, mass in counts.items():
                frets = [midi-p for p in opened if 0 <= midi-p <= 24-capo]
                cost += mass*(min((f*.14 if f else -.65) for f in frets) if frets else 14.)
            cost /= sum(counts.values())
            cost += .022*capo+.035*abs(base[1]-45)+.065*(base not in tunings[:6])
            options.append(dict(tuning=list(base), capo=capo, cost=round(cost, 5)))
    options.sort(key=lambda o: o["cost"])
    # An isolated high melody rarely determines a capo. Fall back to
    # standard if its cost is close and it can reach the observed bass.
    standard = next(o for o in options if o["tuning"] == list(STANDARD) and not o["capo"])
    if standard["cost"] <= options[0]["cost"]+.10 and min(counts) >= STANDARD[0]:
        options.remove(standard)
        options.insert(0, standard)
    return options[:4]


@lru_cache(maxsize=32768)
def hand(shape):
    """Return required fingers and barre spans, or None for an impossible grip."""
    fretted = [v for v in shape if v > 0]
    if not fretted:
        return 0, ()
    low, high = min(fretted), max(fretted)
    if high-low > (4 if low < 7 else 5):
        return None
    fingers, barres = 0, []
    for fret in sorted(set(fretted)):
        last = None
        for i, f in enumerate(shape):
            if 0 <= f < fret:
                last = None  # an open or lower string blocks the barre
            if f == fret:
                if last is None:
                    fingers += 1
                else:
                    barres.append((fret, last, i))
                last = i
    return (fingers, tuple(barres)) if fingers <= 4 else None


def release(frames, e):
    i, k = e["frame"], e["midi"]-21
    tail = frames[i:, 1+k]
    # Hysteresis relative to this attack. Ignore short dips in vibrato.
    threshold = max(.16, e["level"]*.38)
    j = 3
    while j+2 < len(tail) and max(tail[j:j+3]) >= threshold:
        j += 1
    return float(frames[min(len(frames)-1, i+j), 0])


def solve(events, frames, setup):
    # State = score, sounding (fret, estimated release) on each string,
    # hand anchor, last attack, linked history. Keep alternate placements.
    opened = [v+setup["capo"] for v in setup["tuning"]]
    states = [(0., ((-1, 0.),)*6, 0, -1., None)]
    for batch in group(events):
        start = batch[0]["start"]
        for e in batch:
            e["ridgeEnd"] = release(frames, e)
            e["positions"] = [(s, e["midi"]-p) for s, p in enumerate(opened)
                              if 0 <= e["midi"]-p <= 24-setup["capo"]]
        # Keep simultaneous attacks locked. A newer group can release an
        # older finger at a cost, but cannot play two pitches on one string.
        beam = [(score, held, anchor, last, history, (), 0)
                for score, held, anchor, last, history in states]
        for event in sorted(batch, key=lambda e: -e["strength"]):
            options = {}
            harmonic = any(abs(event["midi"]-other["midi"]) in (12, 19, 24, 28, 31)
                           and not other.get("strumSupport")
                           and other["level"] > event["level"]+.18 for other in batch)
            # A strong attack on a playable upper string can coincide
            # with a much louder, already ringing octave below.
            independent = (event["onset"] >= .8 and event["gain"] >= 3
                           and event["rise"] >= .35 and len(batch) >= 3
                           and any(n["midi"] == event["midi"]-12 and n["gain"] < 1.1
                                   for n in batch))
            penalty = .26 if independent else .36
            confidence = event["strength"]
            if harmonic and not event.get("innerOctave"):
                confidence -= penalty
            if (event["gain"] < 1.1 and event["rise"] < .28 and
                    not event.get("recovered") and not event.get("partialAttack") and
                    not event.get("phaseReset")):
                confidence -= .30
            placements = [(-1, -1)]+event["positions"]
            for score, held, anchor, last, history, assigned, mask in beam:
                active = [pair if pair[1] > start else (-1, 0.) for pair in held]
                for string, fret in placements:
                    if string < 0:
                        choice = (score, held, anchor, last, history, assigned, mask)
                    else:
                        if mask & (1 << string):
                            continue
                        penalty = .023*fret + .25*(held[string][1] > start+.06)
                        sounding = active.copy()
                        sounding[string] = (fret, event["ridgeEnd"])
                        locked = mask | (1 << string)
                        shape = tuple(f for f, _ in sounding)
                        fingers = hand(shape)
                        tap = False
                        if not fingers:
                            for index in sorted(range(6), key=lambda j: sounding[j][1]):
                                if locked & (1 << index) or sounding[index][0] <= 0:
                                    continue
                                sounding[index] = (-1, 0.)
                                penalty += .27
                                fingers = hand(tuple(f for f, _ in sounding))
                                if fingers:
                                    break
                        if not fingers:
                            # A single high, independently attacked pitch may
                            # use the other hand while a lower grip is held.
                            if fret < 12 or event["onset"] < .8 or not mask:
                                continue
                            if not hand(tuple(-1 if j == string else f
                                              for j, (f, _) in enumerate(sounding))):
                                continue
                            tap = True
                            penalty += .48
                        move = abs(fret-anchor) if anchor and fret else 0
                        available = 3+min(.6, max(0, start-last))*24
                        if move > available+3 and not tap:
                            continue
                        penalty += .019*move+.17*max(0, move-available)
                        if fingers:
                            penalty += .015*fingers[0]+.025*len(fingers[1])
                        gain = 2.6*(confidence-.33)-penalty
                        choice = (score+gain, tuple(sounding), anchor if tap else fret or anchor,
                                  start, history, assigned+((event,string,fret,tap),), locked)
                    key = (choice[1], choice[2], choice[6])
                    if key not in options or options[key][0] < choice[0]:
                        options[key] = choice
            beam = sorted(options.values(), key=lambda v: -v[0])[:18]
        states = [(v, held, anchor, last, (history, assigned, held))
                  for v, held, anchor, last, history, assigned, mask in beam]
    history = states[0][-1]
    chunks = []
    while history:
        history, assigned, held = history
        chunks.append((assigned, held))
    kept, active = [], {}
    for assigned, held in reversed(chunks):
        if not assigned:
            continue
        start = min(e["start"] for e, *_ in assigned)
        for s, old in active.items():
            if held[s][0] < 0 or any(j == s for _, j, *_ in assigned):
                old["end"] = min(old["end"], start)
        for e, s, fret, tap in assigned:
            note = dict(e, string=6-s, fret=fret, end=e["ridgeEnd"],
                        techniques=["tapping?"] if tap else [])
            active[s] = note
            kept.append(note)
    return sorted(kept, key=lambda e: e["start"])


def distinct_attacks(notes, audio, frames):
    """Reject a second peak on the same broad onset after both pass pitch checks."""
    last = {}
    kept = []
    for n in notes:
        pitch = n["midi"]
        prev = last.get(pitch)
        if prev and n["start"]-prev["start"] < .12 and n["gain"] < 2:
            curve = frames[prev["frame"]:n["frame"]+1,pitch+68]
            if (curve.min() > .65*min(prev["onset"], n["onset"]) and
                    not phase_reset(audio, pitch, n["start"])):
                if prev["string"] != n["string"]:
                    if abs(prev["end"]-n["end"]) < .012:
                        continue
                elif prev["ridgeEnd"] >= n["start"]:
                    # The solver shortened the first event at the false pick.
                    # Restore the continuous ridge only where the hand fits.
                    extended = dict(prev, end=min(prev["ridgeEnd"], n["end"]))
                    others = [v for v in notes if v is not n and v is not prev]
                    if fits_sustain(extended, others, []):
                        prev["end"] = extended["end"]
                        continue
        kept.append(n)
        last[pitch] = n
    return kept


def restore_grip_notes(events, notes):
    """Revisit rejected attacks only when a nearby voicing confirms the string."""
    if len(notes) < 3:
        return notes
    groups = group(notes, .07)
    accepted = {(n["frame"], n["midi"]) for n in notes}
    cursor = 0
    extra = []
    for batch in group(events, .065):
        t = batch[0]["start"]
        while cursor < len(groups) and groups[cursor][0]["start"] < t-1.6:
            cursor += 1
        near = [g for g in groups[cursor:cursor+28] if abs(g[0]["start"]-t) < 1.6]
        active = [n for g in near for n in g if abs(n["start"]-t) < .07]
        if len(active) < 3:
            continue
        positions = {(n["midi"], n["string"]) for n in active}
        for e in batch:
            m = e["midi"]
            if (e["frame"], m) in accepted or e["gain"] < 2 or e["rise"] < .2:
                continue
            if min(abs(n["midi"]-m) for n in active) < 3:
                continue
            for g in near:
                if not .14 < abs(g[0]["start"]-t) < 1.6:
                    continue
                if len(positions & {(n["midi"], n["string"]) for n in g}) < 2:
                    continue
                match = next((n for n in g if n["midi"] == m), None)
                if not match or any(n["string"] == match["string"] for n in active):
                    continue
                addition = dict(e, string=match["string"], fret=match["fret"],
                                positions=match["positions"], techniques=[],
                                end=e["ridgeEnd"], gripRepeat=True)
                if fits_sustain(addition, notes, extra):
                    extra.append(addition)
                    active.append(addition)
                    break
    return sorted(notes+extra, key=lambda e: e["start"]) if extra else notes


def fits_sustain(note, notes, extra):
    """Check every hand change without shortening any previously accepted note."""
    start, end = note["start"], note["end"]
    if end <= start:
        return False
    overlap = [n for part in (notes, extra) for n in part
               if n["end"] > start and n["start"] < end]
    if any(n["string"] == note["string"] for n in overlap):
        return False
    overlap.append(note)
    for t in {max(start, n["start"]) for n in overlap}:
        shape = [-1]*6
        for n in overlap:
            if n["start"] <= t < n["end"] and "tapping?" not in n["techniques"]:
                shape[6-n["string"]] = n["fret"]
        if not hand(tuple(shape)):
            return False
    return True


def choose_positions(events, frames):
    """Check the strongest tuning alternatives against complete playing paths."""
    options = tuning_options(events)
    results = []
    for setup in options[:2]:
        notes = solve(events, frames, setup)
        # Penalize loss of reliable attacks and shortened rings. Do not
        # infer a capo solely because a part stays in the upper register.
        mass = sum(e["strength"] for e in events) or 1.
        retained = sum(n["strength"] for n in notes)/mass
        releases = sum(min(.4, n["ridgeEnd"]-n["end"]) for n in notes)
        fit = setup["cost"]+.015*setup["capo"]+1.4*(1-retained)+releases/mass
        setup["pathCost"] = round(fit, 5)
        results.append((fit, setup, notes))
    _, setup, notes = min(results, key=lambda row: row[0])
    return setup, [o for o in options if o is not setup], restore_grip_notes(events, notes)
