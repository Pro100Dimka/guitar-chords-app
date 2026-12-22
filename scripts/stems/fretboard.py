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
                 and (phase_reset(audio, midi, start) or
                      (stereo is not None and harmonic_attack(stereo, start, midi))))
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
    picks = strum_support(audio, frames, check_picking(audio, frames, picks), stereo)
    picks = repeated_grips(audio, frames, stroke_evidence(audio, frames, picks))
    picks = ringing_strokes(audio, frames, repeat_strokes(audio, frames, picks))
    picks = rescore_strokes(audio, frames, picks)
    picks = recover_picking_gaps(audio, frames, quiet_picks(audio, frames, picks))
    picks = reject_locked_partials(audio, review_onsets(audio, frames, picks), stereo)
    return decay_picks(picks, frames, stereo) if stereo is not None else picks


# Logistic model fitted on separate GuitarSet accompaniment recordings.
# Intercept, stroke_features columns, then stroke_spectrum columns.
STROKE_WEIGHTS = np.array([
    -2.88143, -6.50825, 4.0181, 5.43456, .51569, .71797, -3.50577,
    -9.7154, 3.30758, 3.5686, -1.25291, -.97116, -2.41241, 4.07367,
    10.94551, -10.23275, 4.50186, -1.81822, .19996, -.40275, -2.716,
    3.74792, -.02797, -1.95594, 2.7502, -1.7503, -.04459, -.21268,
    -.7699, .54509, .08746, .12014, 4.39788, -9.54246, .29494])


def stroke_spectrum(audio, times, pitches):
    """Relative harmonic power and noise around each proposed string attack."""
    result = np.zeros((len(times), 10))
    if not len(times):
        return result
    size = 1024
    window = np.hanning(size)
    # Bound scratch space by the batch size even for a full recording.
    offsets = np.arange(size)
    def spectrum(start):
        indices = start[:, None]+offsets
        valid = (indices >= 0) & (indices < len(audio))
        samples = audio[np.clip(indices, 0, len(audio)-1)]*valid
        return abs(np.fft.rfft(samples*window))
    for i in range(0, len(times), 128):
        part = slice(i, i+128)
        pos = np.clip(np.rint(times[part]*RATE).astype(int), 0, len(audio))
        before = spectrum(pos-size)
        after = spectrum(pos)
        f = 440*2**((pitches[part]-69)/12)
        bins = np.rint(f[:, None]*np.arange(1, 6)*size/RATE).astype(int)
        old = np.take_along_axis(before, bins, axis=1)
        new = np.take_along_axis(after, bins, axis=1)
        scale = after.max(axis=1, keepdims=True)+1e-10
        growth = np.maximum(0, new-old)/scale
        tone = new/scale
        noise = after[:, 96:].sum(axis=1)/(after.sum(axis=1)+1e-10)
        result[part] = np.column_stack((
            tone[:, :3], tone[:, 3:].max(axis=1), growth[:, 0],
            growth[:, 1:].max(axis=1), growth.sum(axis=1), noise,
            (after > .1*scale).mean(axis=1),
            np.minimum(1., old[:, 0]/scale[:, 0])))
    return result


# Logistic calibration on disjoint GuitarSet accompaniments. Ordered as
# intercept, stroke_features, stroke_spectrum, then attack_context.
ATTACK_WEIGHTS = np.array([
    -3.56506, -4.27433, 4.42653, 0.49405, -1.84569, -0.03837,
    -3.4549, -9.39356, 2.33052, 1.75178, -1.40719, -0.79254,
    -2.50715, 6.04487, 12.82787, -5.21578, 0.35746, -0.05494,
    -0.26223, -0.93543, -2.77209, 6.81091, -0.31665, -1.1307,
    2.16422, -2.29797, -0.24051, -0.41205, -0.68767, 0.74021,
    -0.4723, 0.83338, 4.39976, -13.14855, 0.43988, 1.94166,
    -0.71648, -1.88916, 8.01883, 5.14368, 2.97669, -0.0474,
    -0.08646, 0.083, -2.6363, 3.83849, -0.28335, 0.04775,
    -0.21492, 0.84919, -1.16715, 1.41835, -0.63433, -0.27403,
    -0.23517, -0.08789, 0.48774, 0.18809, 0.10936])


# Fitted with fit_stroke_model.py --repeat. ATTACK_WEIGHTS feature
# order followed by repeat_features. Used only for chord repetitions.
REPEAT_WEIGHTS = np.array([
    -3.55513, -4.17075, 3.97961, 0.91569, -1.65173, 1.0864,
    -3.69064, -9.76281, 2.12551, 1.8297, -0.9599, -0.09464,
    -2.41971, 6.55251, 12.35112, -4.98868, 0.13395, 0.23228,
    -0.30683, -0.83256, -2.54833, 5.77352, -0.15243, -1.24369,
    1.80939, -1.62811, -0.40728, -0.73922, -0.41819, -0.39899,
    -0.4969, 1.45578, 5.0905, -8.42579, 0.00988, 1.05717,
    1.3695, -1.58368, 7.76464, 3.24426, 4.27139, -0.05725,
    -0.13135, -0.01845, -2.12817, 3.03215, -0.51771, 0.13651,
    0.19072, 0.69432, -1.07488, 1.09517, -0.55148, -0.05347,
    0.24447, 0.04713, 0.26695, 0.09381, 0.0378, 2.40392,
    -0.78984, 2.00023, -2.18363, -0.17806, 0.09685, -0.64226,
    -0.46339, -0.27047, 0.30076, 0.36013, 0.79885, 0.12719,
    -1.40598, 1.52825, 0.62421, 0.18452, -11.69216, -88.64641,
    -7.21656])


# Fitted with fit_stroke_model.py --joint. Repeat feature order, followed
# by synchronized onset evidence from other pitches in the same sweep.
JOINT_WEIGHTS = np.array([
    -4.16051, -4.11461, 1.95784, 1.03879, -0.48324, 0.53342,
    -3.87223, -8.69487, 2.32009, 2.72597, -0.96717, 0.21624,
    -1.9909, 5.82141, 11.642, -5.85412, 1.18375, -1.34318,
    -0.52987, 1.28739, 0.28874, 6.9993, 2.06386, -1.41139,
    1.33393, -1.55952, -0.63698, -0.57262, -0.42505, -0.46697,
    -0.28754, 1.51216, 4.09437, -5.8468, -0.0432, 1.31084,
    0.78108, -1.01237, 2.11915, 7.74289, 3.68835, -0.04956,
    -0.08591, -0.06019, -1.50385, 2.5796, -0.39674, 0.29125,
    0.35924, 0.7547, -0.99423, 0.83676, -0.596, -0.08316,
    0.38083, -0.09549, 0.36808, 0.08722, -0.04045, 1.57879,
    -1.48514, 1.91507, -2.5566, 0.44, -0.06692, -0.71646,
    -0.54634, -0.52372, 0.01621, 0.2593, 0.59383, 0.25611,
    -1.42832, 1.90463, 1.15266, 0.1929, -24.06612, -66.07758,
    2.60091, 5.3979, -0.20938, 0.07123, 0.06564, -0.99262,
    -1.43573, 1.578, 0.03177, -0.24949, 0.73783, 0.33306,
    -0.14521, -2.41001, -0.08742, -0.50552, 0.27691, -0.61671,
    0.37088, -2.56861, -5.39595, 0.05817, -1.68117, 4.04625,
    -0.43609, 0.13268, -0.63761])


def joint_features(frames, rows, pitches, evidence):
    """Evidence shared by strings of a gesture, without assuming a chord shape."""
    if not len(rows):
        return np.empty((0, 26))
    times = frames[rows, 0]
    scores = evidence[:, :58] @ ATTACK_WEIGHTS[1:]+ATTACK_WEIGHTS[0]
    confidence = 1/(1+np.exp(-np.clip(scores, -20, 20)))
    peaks = frames[:, 89:]
    # Compare onset curves over the sweep. A pair of harmonically related
    # peaks is a possible duplicate, not two independent votes.
    first = np.searchsorted(times, times-.05)
    stop = np.searchsorted(times, times+.05)
    result = np.empty((len(times), 26))
    for i in range(0, len(times), 256):
        part = slice(i, i+256)
        cols = np.arange((stop[part]-first[part]).max())
        ids = first[part, None]+cols
        valid = ids < stop[part, None]
        ids = np.minimum(ids, len(times)-1)
        interval = pitches[ids]-pitches[part, None]
        other = valid & (abs(interval) > 1)
        harmonic = np.isin(abs(interval), (12, 19, 24, 28, 31))
        free = other & ~harmonic
        offset = times[ids]-times[part, None]
        prob = confidence[ids]*free
        vote = prob*(1-abs(offset)/.08)
        # Require a common rise, not just two high activations from ringing.
        onset = evidence[ids, 0]
        rise = np.maximum(0., onset-evidence[ids, 10])
        level = evidence[ids, 1]
        delta = rise*level*free
        shared = (delta*evidence[ids, 36]).sum(axis=1)
        own = confidence[part]
        best = vote.max(axis=1)
        total = vote.sum(axis=1)
        below = (confidence[ids]*other*harmonic*(interval < 0)).max(axis=1)
        above = (confidence[ids]*other*harmonic*(interval > 0)).max(axis=1)
        leading = (vote*(offset < 0)).sum(axis=1)
        trailing = (vote*(offset > 0)).sum(axis=1)
        # Measure synchronous changes in the model's full pitch field.
        r = rows[part]
        on = peaks[r]
        growth = np.maximum(0., on-peaks[np.maximum(0, r-3)])
        growth[np.arange(len(r)), pitches[part]-21] = 0
        energy = growth*frames[np.minimum(r+2, len(frames)-1), 1:89]
        previous = np.maximum(0, r-8)
        later = np.minimum(len(frames)-1, r+8)
        support = frames[r, pitches[part]-20]
        held = frames[previous, pitches[part]-20]
        after = frames[later, pitches[part]-20]
        result[part] = np.column_stack((
            best, total, leading, trailing, below, above, delta.max(axis=1),
            delta.sum(axis=1), shared, (prob*delta).sum(axis=1),
            (vote*(abs(offset) < .018)).sum(axis=1), (free*level).sum(axis=1),
            (vote*evidence[ids, 1]).max(axis=1), energy.max(axis=1), energy.sum(axis=1),
            own*total, own*below, own*above, held*best, after*best, support*total,
            evidence[part, 0]*best, evidence[part, 1]*best,
            evidence[part, 34]*total, evidence[part, 35]*total,
            (prob*evidence[ids, 28]).max(axis=1)))
    return result


def repeated_candidates(groups, times, pitches):
    """Look for a prior strike of the same string pitch within a chord run."""
    prior = defaultdict(list)
    chord_times = []
    for batch in groups:
        if len(batch) < 2:
            continue
        chord_times.append(batch[0]["start"])
        for note in batch:
            prior[note["midi"]].append(note["start"])
    result = np.zeros(len(times), dtype=bool)
    if len(chord_times) < 3:
        return result
    count = np.searchsorted(chord_times, times+1.)-np.searchsorted(chord_times, times-1.)
    for pitch, starts in prior.items():
        idx = np.flatnonzero((pitches == pitch) & (count >= 3))
        t = times[idx]
        result[idx] = np.searchsorted(starts, t-.085) > np.searchsorted(starts, t-.8)
    return result


def review_onsets(audio, frames, events):
    """Score attacks independently of the selected fingering or beat grid."""
    if len(events) < 8:
        return events
    rows, pitches, features = stroke_features(frames)
    if not len(rows):
        return events
    times = frames[rows, 0]
    spectrum = stroke_spectrum(audio, times, pitches)
    context = attack_context(audio, times, pitches)
    evidence = np.column_stack((features, spectrum, context))
    logits = evidence @ ATTACK_WEIGHTS[1:]+ATTACK_WEIGHTS[0]
    indices = {(int(j), int(m)): k for k, (j, m) in enumerate(zip(rows, pitches))}
    groups = group(events, .065)
    centers = np.array([g[0]["start"] for g in groups])
    repeated = repeated_candidates(groups, times, pitches)
    fresh = np.zeros(len(rows), dtype=bool)
    ringing = np.zeros(len(rows), dtype=bool)
    stable = np.zeros(len(rows), dtype=bool)
    chord_times = np.array([batch[0]["start"] for batch in groups if len(batch) >= 2])
    nearby = np.searchsorted(chord_times, times+1.)-np.searchsorted(chord_times, times-1.)
    in_run = nearby >= 3
    joint = np.zeros(len(rows), dtype=bool)
    individual = logits.copy()
    if in_run.any():
        # Retain weak simultaneous candidates until all strings have voted.
        # Estimate phase and pitch history once for this chord neighbourhood.
        change = repeat_features(audio, times[in_run], pitches[in_run])
        together = joint_features(frames, rows, pitches, evidence)[in_run]
        inputs = np.column_stack((evidence[in_run], change, together))
        revised = inputs @ JOINT_WEIGHTS[1:]+JOINT_WEIGHTS[0]
        # A loud neighbouring string can mask a weak one or make a held
        # pitch look new. Demand growth when a strong tone is already there.
        rising = features[in_run, 1]-features[in_run, 2] > .15
        distinct = (change[:, 6] < .3) | rising | (change[:, 5] < .12)
        coherent = (together[:, 0] > .2) & (together[:, 6] > .08)
        joint[in_run] = coherent & distinct & (change[:, 4] > .12) & (revised > -.45)
        # Keep isolated re-plucks on the single-pitch model when there is
        # no independent attack nearby.
        individual[repeated] = (inputs[repeated[in_run], :len(REPEAT_WEIGHTS)-1]
                                @ REPEAT_WEIGHTS[1:]+REPEAT_WEIGHTS[0])
        logits[in_run] = np.where(coherent, revised, individual[in_run])
        history = change[repeated[in_run]]
        stable[repeated] = (history[:, 6] > .25) & (history[:, 5] < .25)
        fresh[repeated] = (history[:, 0] > .065) & (history[:, 4] > .18)
        ringing[repeated] = (history[:, 3] < .1) & (history[:, 4] < .25)
    active = defaultdict(list)
    keep = []
    for i, batch in enumerate(groups):
        for n in batch:
            pitch = n["midi"]
            k = indices.get((n["frame"], pitch))
            active[pitch].append(n["start"])
            if k is not None and not (n.get("phaseReset") or n.get("independentPartials")):
                # The upper octave accounts for every even harmonic of a
                # proposed bass. Require evidence outside that shared set
                # if the bass was already sounding and barely rose.
                if (in_run[k] and n["rise"] < .2 and logits[k] < 0 and
                        any(o["midi"] == pitch+12 and o["strength"] > n["strength"]+.15
                            for o in batch)):
                    growth = partials(audio, pitch, n["start"])
                    if (growth[::2].max() < .25*growth[1] and
                            not phase_reset(audio, pitch, n["start"])):
                        continue
                # A neighbour may support timing but cannot by itself
                # establish the pitch of a string already ringing.
                strength = min(logits[k], individual[k]) if len(batch) > 1 else logits[k]
                weak = strength < (-2. if len(batch) == 1 else -1.4) and n["level"] < .65
                quiet = context[k, 0] < .15 and context[k, 1] < .15
                if ringing[k] and quiet and logits[k] < -.55 and n["onset"] < .68:
                    # The next string in an even picking run can be soft
                    # enough to resemble the ringing chord behind it.
                    gaps = np.diff(centers[max(0, i-4):i+5])
                    step = np.median(gaps)
                    regular = (len(batch) == 1 and .1 < step < .5 and
                               np.count_nonzero(abs(gaps-step) < .2*step) >= .65*len(gaps))
                    if not regular:
                        continue
                if weak and (quiet or (len(batch) > 1 and strength < -2)):
                    # A quiet string can still have a coherent new attack.
                    # Preserve clear onset peaks and independent partials
                    # even if the mix masks the broadband transient.
                    shape = {other["midi"] for other in batch}
                    growth = independent_growth(audio, pitch, n["start"], shape)
                    pos = round(n["start"]*RATE)
                    block = audio[pos:pos+len(PICK_WINDOW)]
                    if len(block) == len(PICK_WINDOW) and n["onset"] < .7:
                        scale = abs(np.fft.rfft(block*PICK_WINDOW)).max()
                        if np.count_nonzero(growth > .12*scale) < 2:
                            continue
            keep.append(n)

    # Anchor new candidates to observed spectral peaks, never a predicted beat.
    # Test the strongest pitch first so satellites cannot suppress the source.
    extra = []
    for k in np.argsort(-logits):
        if logits[k] < -.45:
            break
        if logits[k] < .15 and not (joint[k] or (fresh[k] and logits[k] >= -.35)):
            continue
        pitch, j, t = int(pitches[k]), int(rows[k]), float(times[k])
        if any(abs(time-t) < .095 for time in active[pitch]):
            continue
        i = int(centers.searchsorted(t))
        if not i or i == len(groups):
            continue
        adjacent = groups[max(0, i-4):i+4]
        simultaneous = {n["midi"] for g in adjacent for n in g if abs(n["start"]-t) < .075}
        # Neighbour votes can locate a missed sweep. Once the gesture is
        # known, every additional string still needs evidence of its own.
        if simultaneous and individual[k] < .5:
            continue
        supported = ((stable[k] and logits[k] >= .5 or joint[k] and logits[k] >= .1) and
                     any(abs(n["start"]-t) < .045 for g in adjacent for n in g))
        if any(abs(pitch-m) == 1 for m in simultaneous):
            continue
        if (any(abs(pitch-m) in (12, 19, 24) for m in simultaneous) and
                not (supported and logits[k] >= 2 and fresh[k])):
            continue
        if not any(pitch == n["midi"] for g in adjacent for n in g) and logits[k] < 1.6:
            continue
        if simultaneous and not supported and (logits[k] < 1. or len(simultaneous) < 2):
            continue
        if not supported and context[k, 1] < (.1 if fresh[k] or joint[k] else .13):
            continue
        if not renewed_string(audio, pitch, t, simultaneous):
            continue
        onset, level, prior = map(float, features[k, :3])
        extra.append(dict(start=t, frame=j, midi=pitch, gain=1., recovered=True,
                          strength=.5*level+.4*onset+.08, rise=level-prior,
                          onset=onset, level=level))
        active[pitch].append(t)
    return sorted(keep+extra, key=lambda n: n["start"])


def onset_curve(audio):
    """Positive complex spectral change in short frames, sampled every 4 ms."""
    hop = 64
    width = 512
    windows = np.lib.stride_tricks.sliding_window_view(
        np.pad(audio, width//2), width)[::hop]
    taper = np.hanning(width)
    result = np.zeros((len(windows), 3))
    for start in range(2, len(windows), 512):
        z = np.fft.rfft(windows[start-2:start+512]*taper)[:, 2:194]
        mag = abs(z)
        # Predict stationary partials including their phase drift.
        delta = z[1:-1]*z[:-2].conj()
        predicted = z[1:-1]*delta/np.maximum(abs(delta), 1e-25)
        growing = mag[2:] > mag[1:-1]
        err = abs(z[2:]-predicted)*growing
        flux = np.maximum(0, mag[2:]-mag[:-2])
        scale = mag[2:].sum(1)+mag[:-2].sum(1)+1e-15
        result[start:start+512] = np.column_stack((
            err.sum(1)/scale, flux.sum(1)/scale,
            flux[:, 22:].sum(1)/(mag[2:, 22:].sum(1)+mag[:-2, 22:].sum(1)+1e-15)))
    return result


def repeat_features(audio, times, pitches):
    """Contrast a new excitation with predictable sustain at the same pitch."""
    width, hop = 768, 192
    windows = np.lib.stride_tricks.sliding_window_view(
        np.pad(audio, width//2), width)[::hop]
    taper = np.hanning(width)
    result = np.empty((len(times), 20))
    # Batch nearby hypotheses so strings within a stroke share FFTs.
    for i in range(0, len(times), 128):
        part = slice(i, i+128)
        centers = np.rint(times[part]*RATE/hop).astype(int)
        slots, inverse = np.unique(np.clip(centers[:, None]+np.arange(-7, 8),
                                           0, len(windows)-1), return_inverse=True)
        z = np.fft.rfft(windows[slots]*taper)
        mag = abs(z)
        idx = inverse.reshape(len(centers), 15)
        f = 440*2**((pitches[part]-69)/12)
        bins = np.rint(f[:, None]*np.arange(1, 7)*width/RATE).astype(int)
        tones = z[idx[:, :, None], bins[:, None, :]]
        level = abs(tones)
        scale = mag.max(axis=1)[idx].max(axis=1)[:, None]+1e-10
        # A decaying partial remains predictable even when detuned. Fit
        # its complex gain from three preceding frames, without allowing
        # unstable extrapolation from a spectral valley.
        history = np.lib.stride_tricks.sliding_window_view(tones, 5, axis=1)
        past = history[..., :3]
        gain = (history[..., 1:4]*past.conj()).sum(axis=-1)/(
            (abs(past)**2).sum(axis=-1)+(.01*scale[:, None])**2)
        estimate = history[..., 3]*gain/np.maximum(1., abs(gain))
        residual = abs(history[..., 4]-estimate)/scale[:, None]
        rising = level[:, 4:] >= level[:, 3:-1]
        # Subtract background fluctuations. Ordinary beating or vibrato
        # should not get the same support as a localized phase break.
        peak = (residual*rising)[:, 2:7].max(axis=1)
        base = np.median(residual[:, :3], axis=1)
        new = np.maximum(0., peak-base)
        before = level[:, :5].mean(axis=1)/scale
        after = level[:, 9:].mean(axis=1)/scale
        growth = after-before
        # Compare weak spectral components against their local background.
        # Strong sustained fundamentals are deliberately excluded.
        weak = np.partition(mag[:, 3:240], 180, axis=1)[:, :180]
        spread = np.linalg.norm(weak, axis=1)**2/(np.linalg.norm(weak**2, axis=1)+1e-15)
        noise = spread[idx]
        bright = weak.mean(axis=1)[idx]/scale
        result[part] = np.column_stack((
            new[:, :3], new.max(axis=1), new.sum(axis=1),
            base.sum(axis=1), before[:, :2], after[:, :2],
            growth[:, :2], growth.max(axis=1), growth.sum(axis=1),
            (before*new).sum(axis=1), (after*new).sum(axis=1),
            noise[:, 5:10].max(axis=1)-noise[:, :5].mean(axis=1),
            bright[:, 5:10].max(axis=1), bright[:, :5].mean(axis=1),
            bright[:, 10:].mean(axis=1)))
    return result


def attack_context(audio, times, pitches):
    """Local attack contrast and phase discontinuity at string harmonics."""
    curve = onset_curve(audio)
    result = np.zeros((len(times), 24))
    width = 640
    taper = np.hanning(width)
    for i in range(0, len(times), 96):
        part = slice(i, i+96)
        pos = np.rint(times[part]*RATE).astype(int)
        j = np.clip(pos[:, None]//64+np.arange(-22, 23), 0, len(curve)-1)
        change = curve[j]
        peak = change[:, 16:30].max(axis=1)
        floor = np.median(change, axis=1)
        contrast = np.minimum(6., peak/(floor+.005))
        outer = np.maximum(change[:, :14].max(axis=1), change[:, 32:].max(axis=1))
        # Consecutive windows at each partial. A stationary detuned tone
        # advances by the same phase step on both sides of the onset.
        indices = pos[:, None]+np.arange(-2*width, 2*width)
        values = audio[np.clip(indices, 0, len(audio)-1)]*((indices >= 0) & (indices < len(audio)))
        z = np.fft.rfft(values.reshape(-1, 4, width)*taper, axis=-1)
        hz = 440*2**((pitches[part]-69)/12)
        bins = np.rint(hz[:, None]*np.arange(1, 6)*width/RATE).astype(int)
        tones = np.take_along_axis(z, bins[:, None, :], axis=2)
        steps = tones[:, 1:]*tones[:, :-1].conj()
        jump = abs(np.angle(steps[:, 1:2]*steps[:, ::2].conj())).min(axis=1)
        mag = abs(tones)
        scale = abs(z[:, 1:3]).max(axis=(1, 2))[:, None]+1e-9
        reset = jump*np.minimum(mag[:, 1], mag[:, 2])/scale
        growth = (mag[:, 2]-mag[:, 1])/scale
        gain = (mag[:, 2]-mag[:, 1])/(mag[:, 2]+mag[:, 1]+.015*scale)
        result[part] = np.column_stack((
            peak, floor, contrast, peak-outer, reset[:, :3],
            reset.max(axis=1), reset.sum(axis=1), growth[:, :3],
            growth.max(axis=1), gain[:, :3]))
    return result


def stroke_features(frames):
    """Pitch-relative evidence for a new pluck, independent of tuning and tempo."""
    attacks = frames[:, 89:]
    levels = frames[:, 1:89]
    peaks = ((attacks[1:-1] >= .24) & (attacks[1:-1] > attacks[:-2]) &
             (attacks[1:-1] >= attacks[2:]))
    rows, keys = np.nonzero(peaks[:, 13:68])
    rows += 1
    keys += 13
    span = np.arange(-8, 12)
    indices = np.clip(rows[:, None]+span, 0, len(frames)-1)
    ridge = levels[indices, keys[:, None]]
    on = attacks[indices, keys[:, None]]
    valid = (ridge[:, 8:15].max(axis=1) >= .18) & (on[:, 8] >= on[:, 8:13].max(axis=1))
    rows, keys, ridge, on = rows[valid], keys[valid], ridge[valid], on[valid]
    onset = on[:, 8]
    level = ridge[:, 8:15].max(axis=1)
    before = ridge[:, :8].min(axis=1)
    prior = on[:, :7].max(axis=1)
    after = ridge[:, 11:17].mean(axis=1)
    # Compare attack salience to the rest of this stroke and to its octave.
    simultaneous = attacks[rows]*levels[np.minimum(rows+2, len(frames)-1)]
    simultaneous[np.arange(len(rows)), keys] = 0
    lower = simultaneous[np.arange(len(rows)), keys-12]
    upper = simultaneous[np.arange(len(rows)), keys+12]
    features = np.column_stack((
        onset, level, before, after, ridge[:, 8], ridge[:, 7], ridge[:, 6],
        on[:, 7], on[:, 9], prior, on[:, 3:8].min(axis=1), on[:, 9:14].min(axis=1),
        ridge[:, 8:15].min(axis=1), onset*level, level*before, onset*before,
        simultaneous.max(axis=1), simultaneous.sum(axis=1), lower, upper,
        ridge[:, :5].mean(axis=1), ridge[:, 15:].mean(axis=1),
        on[:, 10:15].max(axis=1), on[:, 4:7].mean(axis=1)))
    return rows, keys+21, features


def recover_picking_gaps(audio, frames, events):
    """Test missing subdivisions before assigning strings and sustain."""
    groups = group(sorted(events, key=lambda n: n["start"]), .065)
    times = np.array([g[0]["start"] for g in groups])
    probes = []
    for i in range(1, len(groups)-2):
        gap = times[i+1]-times[i]
        if gap < .2 or gap > 1.2:
            continue
        left, right = max(0, i-6), i+8
        nearby = groups[left:right]
        if len(nearby) < 6 or sum(len(g) == 1 for g in nearby) < .8*len(nearby):
            continue
        intervals = np.diff(times[left:right])
        step = np.median(intervals)
        if not .1 <= step <= .5:
            continue
        count = round(gap/step)
        if (count not in (2, 3) or abs(gap/step-count) > .3 or
                np.count_nonzero(abs(intervals-step) < .2*step) < .65*len(intervals)):
            continue
        pitches = {n["midi"] for g in nearby for n in g}
        for k in range(1, count):
            adjacent = {n["midi"] for g in groups[i:i+2] for n in g}
            probes.append((times[i]+gap*k/count, min(.055, .28*step), pitches, adjacent))
    if not probes:
        return events
    rows, pitches, features = stroke_features(frames)
    ts = frames[rows, 0]
    extra = []
    for center, radius, nearby, adjacent in probes:
        lo, hi = np.searchsorted(ts, [center-radius, center+radius])
        if hi <= lo or not stroke_transient(audio, center):
            continue
        spectrum = stroke_spectrum(audio, ts[lo:hi], pitches[lo:hi])
        logits = np.column_stack((features[lo:hi], spectrum)) @ STROKE_WEIGHTS[1:]+STROKE_WEIGHTS[0]
        best = int(logits.argmax())
        pitch = int(pitches[lo+best])
        j = int(rows[lo+best])
        start = float(ts[lo+best])
        if (pitch not in nearby or logits[best] < .4 or
                (pitch in adjacent and not phase_reset(audio, pitch, start)) or
                np.count_nonzero(logits > logits[best]-.6) > 1 or
                not renewed_string(audio, pitch, start, nearby)):
            continue
        onset, level, prior = map(float, features[lo+best, :3])
        extra.append(dict(start=start, frame=j, midi=pitch, gain=1., recovered=True,
                          strength=.5*level+.4*onset+.08, rise=level-prior,
                          onset=onset, level=level))
    return sorted(events+extra, key=lambda n: n["start"])


def stroke_pattern(times, sizes, probes):
    """Align a local rhythm to nearby repetitions, leaving the queried hit out.

    Each match votes once, even when several strings sound. Compare the
    rests as well as the attacks so dense fills cannot match a sparse bar.
    The offsets are continuous seconds, allowing pickups and swing.
    """
    votes = {}
    for t in probes:
        lo, hi = np.searchsorted(times, [t-7, t+7])
        local = times[lo:hi]-t
        distance = abs(local)
        context = local[(distance > .075) & (distance < 1.4)]
        if len(context) < 5 or np.count_nonzero(
                (distance < 1.4) & (sizes[lo:hi] >= 2)) < 3:
            continue
        offsets = (local[:, None]-context).ravel()
        offsets = offsets[(abs(offsets) >= .55) & (abs(offsets) <= 5.5)]
        if not len(offsets):
            continue
        # Cluster alignments suggested by at least four surrounding hits.
        offsets.sort()
        ends = np.searchsorted(offsets, offsets+.065)
        count = ends-np.arange(len(offsets))
        starts = np.flatnonzero(count >= max(4, .65*len(context)))
        selected = []
        for k in starts[np.argsort(-count[starts])]:
            shift = float(np.median(offsets[k:ends[k]]))
            if any(abs(shift-other) < .09 for other in selected):
                continue
            other = local-shift
            near = other[(abs(other) > .075) & (abs(other) < 1.4)]
            if len(near) < 4:
                continue
            error = abs(near[:, None]-context)
            matched = min(np.sum(error.min(0) < .042), np.sum(error.min(1) < .042))
            if matched >= max(4, .72*max(len(context), len(near))):
                selected.append(shift)
            if len(selected) == 6:
                break
        if len(selected) >= 2:
            present = abs(local[:, None]-selected).min(0) < .045
            votes[t] = float(present.mean())
    return votes


def decode_pattern(audio, frames, events, logits):
    """Reconsider individual strings and absent hits in repeated chord runs."""
    batches = group(events, .065)
    times = np.array([float(np.mean([n["start"] for n in g])) for g in batches])
    sizes = np.array([len(g) for g in batches])
    if np.count_nonzero(sizes >= 2) < 4:
        return events
    # Propose gaps only at acoustic peaks, never by tiling a template.
    gaps = set()
    for (j, pitch), score in logits.items():
        if score < -.8:
            continue
        t = float(frames[j, 0])
        i = int(times.searchsorted(t))
        if 0 < i < len(times) and min(t-times[i-1], times[i]-t) > .085:
            gaps.add(t)
    votes = stroke_pattern(times, sizes, [*times, *gaps])
    output = []
    used = defaultdict(list)
    for t, batch in zip(times, batches):
        for n in batch:
            score = logits.get((n["frame"], n["midi"]))
            if t in votes and score is not None and not n.get("phaseReset"):
                if (len(batch) == 1 and votes[t] == 0 and score < -.3
                        and (score < -1 or not stroke_transient(audio, t))):
                    continue
                if (len(batch) > 1 and score < -1 and n["level"] < .6
                        and not n.get("independentPartials")):
                    continue
            output.append(n)
            used[n["midi"]].append(n["start"])
    restored = []
    for t, support in votes.items():
        if support < .5:
            continue
        i = int(times.searchsorted(t))
        batch = batches[i] if t not in gaps else []
        active = {n["midi"] for n in batch}
        nearby = batches[max(0,i-4):i+5]
        if not batch and (any(abs(t-s) < .08 for s in restored) or not stroke_transient(audio, t)):
            continue
        pitches = sorted({n["midi"] for g in nearby for n in g})
        for j in range(*np.searchsorted(frames[:, 0], [t-.04, t+.04])):
            for pitch in pitches:
                score = logits.get((j, pitch), -100)
                if score < (-.45 if batch else -.8) or any(abs(pitch-m) in (0,1,12,19,24) for m in active):
                    continue
                start = float(frames[j, 0])
                if any(abs(start-s) < .09 for s in used[pitch]):
                    continue
                peers = sum(any(n["midi"] == pitch for n in g) for g in nearby)
                if score < .3 and not (batch and peers >= 2) and not phase_reset(audio, pitch, start):
                    continue
                if not renewed_string(audio, pitch, start, active):
                    continue
                ridge = frames[:, pitch-20]
                level = float(ridge[j:j+7].max())
                onset = float(frames[j, pitch+68])
                before = float(ridge[max(0,j-8):j].min())
                output.append(dict(start=start, frame=j, midi=pitch, gain=1.,
                                   strength=.5*level+.4*onset+.08, rise=level-before,
                                   onset=onset, level=level, recovered=True, strokeRepeat=True))
                if not batch and not active:
                    restored.append(t)
                active.add(pitch)
                used[pitch].append(start)
    return sorted(output, key=lambda n: n["start"])


def rescore_strokes(audio, frames, events):
    """Revisit weak and masked notes only inside established chord runs."""
    if len(events) < 6:
        return events
    batches = group(events, .065)
    times = np.array([g[0]["start"] for g in batches])
    sizes = np.array([len(g) for g in batches])
    if np.count_nonzero(sizes >= 2) < 3:
        return events
    runs = []
    for i, t in enumerate(times):
        near = slice(max(0, i-5), i+6)
        context = sizes[near][abs(times[near]-t) < 1.5]
        if np.count_nonzero(context >= 2) >= max(3, .5*len(context)):
            runs.append(i)
    if not runs:
        return events
    rows, pitches, features = stroke_features(frames)
    mask = np.zeros(len(frames), dtype=bool)
    for i in runs:
        batch = batches[i]
        mask[max(0, batch[0]["frame"]-2):batch[-1]["frame"]+4] = True
        if i and times[i]-times[i-1] < .8:
            mask[batches[i-1][-1]["frame"]:batch[0]["frame"]] = True
    relevant = mask[rows]
    rows, pitches, features = rows[relevant], pitches[relevant], features[relevant]
    features = np.column_stack((features, stroke_spectrum(audio, frames[rows, 0], pitches)))
    evidence = features @ STROKE_WEIGHTS[1:]+STROKE_WEIGHTS[0]
    logits = {(int(j), int(m)): float(v) for j,m,v in zip(rows,pitches,evidence)}
    keep, extra = [], []
    last = {}
    active_runs = set(runs)
    for i, batch in enumerate(batches):
        if i not in active_runs:
            keep.extend(batch)
            continue
        t = times[i]
        near = slice(max(0, i-5), i+6)
        for n in batch:
            score = logits.get((n["frame"], n["midi"]))
            if (len(batch) > 1 and score is not None and score < -1.4 and n["level"] < .55
                    and not n.get("phaseReset") and not n.get("innerOctave")
                    and not n.get("independentPartials") and n["rise"] < .25):
                continue
            keep.append(n)
        active = {n["midi"] for n in batch}
        if len(active) >= 6:
            continue
        first, stop = np.searchsorted(rows, [batch[0]["frame"]-2, batch[0]["frame"]+4])
        for index in range(first, stop):
            if evidence[index] < 1.0:
                continue
            j, pitch = int(rows[index]), int(pitches[index])
            start = float(frames[j, 0])
            if start-last.get(pitch, -1.) < .085 or any(
                    abs(n["start"]-start) < .085 and pitch == n["midi"]
                    for g in batches[max(0,i-2):i+3] for n in g):
                continue
            if any(abs(pitch-other) <= 1 or pitch-other in (19,24,28,31) for other in active):
                continue
            related = [g for g in batches[near] if g is not batch and
                       abs(g[0]["start"]-t) < 1.2 and
                       active.intersection(n["midi"] for n in g)]
            peers = sum(any(n["midi"] == pitch and not n.get("recovered") for n in g)
                        for g in related)
            octave = pitch-12 in active
            if octave and (len(active) < 2 or not peers):
                continue
            direct = not octave and renewed_string(audio, pitch, start, active)
            if not direct and not (peers >= 2 and evidence[index] >= 1.25 and
                                   stroke_transient(audio, start) and
                                   not continuous_pick(audio, pitch, start)):
                continue
            onset, level, before = map(float, features[index, :3])
            last[pitch] = start
            extra.append(dict(start=start, frame=j, midi=pitch, gain=1.,
                              strength=.5*level+.4*onset+.08, rise=level-before,
                              onset=onset, level=level, recovered=True, strokeRepeat=True))
    return decode_pattern(audio, frames, sorted(keep+extra, key=lambda n: n["start"]), logits)


def quiet_picks(audio, frames, confirmed):
    """Require growing, independent spectral peaks for weak pitch ridges."""
    times, levels, attacks = frames[:, 0], frames[:, 1:89], frames[:, 89:]
    peaks = ((attacks[1:-1] >= .65) & (attacks[1:-1] > attacks[:-2]) &
             (attacks[1:-1] >= attacks[2:]))
    result = list(confirmed)
    recent = {}
    confirmed = sorted(confirmed, key=lambda e: e["start"])
    anchor = np.array([e["start"] for e in confirmed])
    for row, col in zip(*np.nonzero(peaks[:, 13:68])):
        i, k = int(row)+1, int(col)+13
        start, midi = float(times[i]), k+21
        if start-recent.get(midi, -1.) < .16:
            continue
        onset = float(attacks[i, k])
        ridge = levels[i:i+8, k]
        level = float(ridge.max())
        if (onset < attacks[i:i+6, k].max() or not .24 <= level < .37 or
                np.count_nonzero(ridge > .20) < 3 or onset+level < .95):
            continue
        rise = level-float(levels[max(0, i-6):i, k].min())
        if rise < .12:
            continue
        left, right = np.searchsorted(anchor, [start-.16, start+.16])
        nearby = confirmed[left:right]
        if any(e["midi"] == midi or abs(e["start"]-start) < .08 for e in nearby):
            continue
        pos = round(start*RATE)
        if pos < 1600 or pos+1600 > len(audio):
            continue
        before, after = abs(np.fft.rfft(
            audio[pos-1600:pos+1600].reshape(2, -1)*PICK_WINDOW, n=4096))
        peak = after.max()
        if peak <= 0 or peak < 2*before.max():
            continue
        f = 440*2**((midi-69)/12)
        others = [440*2**((e["midi"]-69)/12) for e in nearby]
        bins = []
        gains = []
        for multiple in range(1, 6):
            hz = multiple*f
            if hz >= RATE/2-50 or any(abs(hz-max(1, round(hz/o))*o) < 16 for o in others):
                continue
            center = round(hz*4096/RATE)
            b = center-4+int(after[center-4:center+5].argmax())
            if (abs(b*RATE/4096-hz) <= max(4, hz*.014) and
                    after[b] > max(.025*peak, 1.6*before[b], after[b-1], after[b+1])):
                bins.append(multiple)
                gains.append(float(after[b]/(before[b]+1e-7)))
        if len(bins) < 2 or not any(h % 2 for h in bins):
            continue
        if 1 not in bins and (len(bins) < 3 or 2 not in bins):
            continue
        recent[midi] = start
        result.append(dict(start=start, midi=midi, strength=.53*level+.34*onset+.13,
                           frame=i, onset=onset, level=level, rise=rise,
                           gain=min(gains), independentPartials=True))
    return sorted(result, key=lambda e: e["start"])


def stroke_transient(audio, start):
    """Broadband onset near a suspected stroke, independent of volume."""
    center = round(start*RATE)
    radius, size, hop = 1600, 256, 64
    if center < radius or center+radius > len(audio):
        return False
    segment = audio[center-radius:center+radius]
    frames = np.lib.stride_tricks.sliding_window_view(segment, size)[::hop]
    magnitude = abs(np.fft.rfft(frames*np.hanning(size)))
    # SuperFlux-style local maximum: vibrato moving to an adjacent
    # frequency bin should not count as a new pick.
    previous = np.maximum.reduce([magnitude[:-2, k:k+96] for k in (3, 4, 5)])
    delta = np.maximum(0, magnitude[2:, 4:100]-previous)
    flux = delta.reshape(len(delta), 6, 16).sum(2)
    flux = flux[:-2]+flux[1:-1]+flux[2:]
    floor = np.median(flux, axis=0)
    # A nearly stationary tone still has tiny window sidelobes. Require
    # energy relative to the local spectrum, not just to previous flux.
    active = (flux > 2*floor) & (flux > max(.002*flux.max(), .01*magnitude.max()))
    return bool(np.any(active[10:-10].sum(1) >= 3))


def partial_reset(audio, pitch, pos, shape):
    # A fresh pick can change phase without increasing loudness.
    # Predict the next complex partial from the previous two.
    size = 640
    window = np.hanning(size)
    freq = 440*2**((pitch-69)/12)*np.arange(1, 6)
    for other in shape-{pitch}:
        f = 440*2**((other-69)/12)
        freq = freq[abs(freq-f*np.maximum(1, np.rint(freq/f))) > RATE/size]
    if not len(freq):
        return False
    block = audio[pos-2*size:pos+2*size].reshape(4, size)*window
    z = block @ np.exp(-2j*np.pi*np.outer(np.arange(size)/RATE, freq))
    scale = abs(np.fft.rfft(block)).max()
    advance = z[1]*z[0].conj()
    change = abs(z[2]-z[1]*advance/(abs(advance)+1e-12))
    if scale <= 0 or not np.any((change > .28*scale) &
                                 (abs(z[2]) > .2*scale) & (abs(z[3]) > .16*scale)):
        return False
    return True


def renewed_string(audio, pitch, start, shape):
    if phase_reset(audio, pitch, start):
        return True
    pos = round(start*RATE)
    if pos < 1600 or pos+1600 > len(audio):
        return False
    scale = abs(np.fft.rfft(audio[pos:pos+1600]*PICK_WINDOW)).max()
    return (independent_growth(audio, pitch, start, shape).max() > .015*scale or
            partial_reset(audio, pitch, pos, shape))


def between_strokes(audio, frames, before, after, shape):
    """Check a possible subdivision without creating notes from the grid."""
    gap = after[0]["start"]-before[0]["start"]
    if not .19 <= gap <= .65 or len(shape) < 2:
        return []
    left, right = np.searchsorted(frames[:, 0], [before[-1]["start"]+.085,
                                                after[0]["start"]-.085])
    left, right = max(4, left), min(len(frames)-6, right)
    if left >= right:
        return []
    peaks = []
    for pitch in sorted(shape):
        curve = frames[:, pitch+68]
        j = int(left+curve[left:right].argmax())
        onset = float(curve[j])
        if (onset < .35 or onset <= curve[j-1] or onset < curve[j+1] or
                onset-max(curve[j-4:j].min(), curve[j+1:j+5].min()) < .14):
            continue
        ridge = frames[j:j+6, pitch-20]
        if ridge.max() < .38 or np.count_nonzero(ridge > .29) < 3:
            continue
        level = float(ridge.max())
        peaks.append(dict(start=float(frames[j, 0]), frame=j, midi=pitch,
                          level=level, onset=onset, gain=1., strokeRepeat=True,
                          rise=level-float(frames[j-4:j, pitch-20].min()),
                          strength=.5*level+.4*onset+.08, recovered=True))
    for batch in group(sorted(peaks, key=lambda e: e["start"]), .035):
        if len(batch) < 2 or max(e["onset"] for e in batch) < .54:
            continue
        center = sum(e["start"] for e in batch)/len(batch)
        if min(abs(center-before[0]["start"]-gap*r) for r in (1/3, .5, 2/3)) > .026:
            continue
        if not stroke_transient(audio, center):
            continue
        pitches = {e["midi"] for e in batch}
        supported = [e for e in batch if
                     not any(e["midi"]-m in (12,19,24,28,31) for m in pitches) and
                     renewed_string(audio, e["midi"], e["start"], pitches)]
        if len(supported) >= 2:
            return supported
    return []


def stroke_residue(audio, event, repeated):
    """Check a weak string for persistent ringing or a short percussive click."""
    pos = round(event["start"]*RATE)
    if pos < 1280 or pos+1600 > len(audio) or event["level"] >= .60:
        return False
    pitch = event["midi"]
    if event.get("phaseReset"):
        return False
    if repeated and event.get("rise", 1.) < .20 and continuous_pick(audio, pitch, event["start"]):
        growth = partials(audio, pitch, event["start"])
        if pos >= 1600:
            before = abs(_partial_basis(pitch) @ audio[pos-1600:pos])
            if growth.max() < .08*before.max():
                return True
    block = audio[pos-320:pos+1600].reshape(6, 320)*np.hanning(320)
    spectrum = abs(np.fft.rfft(block))
    peak = spectrum.max()
    if peak <= 0:
        return False
    high = spectrum[:, 30:].sum()/spectrum.sum()
    decay = spectrum[3:].max()/peak
    if decay < .45 and high > .15:
        return True
    # A muted strum may leave one ringing resonance after the noise burst.
    # Protect pitched staccato with a clear harmonic series.
    if high > .10 and event["level"] < .52:
        tone = abs(_partial_basis(pitch) @ audio[pos:pos+1600])
        return bool(tone[1:].max() < .16*tone[0] and
                    (decay < .75 or (repeated and not phase_reset(audio, pitch, event["start"]))))
    return False


def independent_octave(audio, pitch, start):
    """A bass overtone follows twice the phase advance of its fundamental."""
    pos = round(start*RATE)
    if pos < 640 or pos+1920 > len(audio):
        return False
    windows = np.lib.stride_tricks.sliding_window_view(audio[pos-640:pos+1920], 1024)[::256]
    bass, high = (windows @ _attack_basis(m) for m in (pitch-12, pitch))
    if min(abs(high[2:])) < .15*max(abs(high)) or min(abs(bass[2:])) < .15*max(abs(bass)):
        return False
    relative = high*bass.conj()**2
    drift = abs(np.angle(relative[1:]*relative[:-1].conj()))
    return bool(np.count_nonzero(drift[2:] > .35) >= 2 and
                (phase_reset(audio, pitch, start) or rearticulated(audio, pitch, start)))


def ringing_strokes(audio, frames, events):
    """Find fresh attacks on strings still ringing through a chord pattern."""
    batches = group(events, .065)
    shapes = [{n["midi"] for n in g if not n.get("recovered")} for g in batches]
    added = []
    muted = set()
    last = {}
    for i, batch in enumerate(batches):
        if not shapes[i]:
            continue
        t = batch[0]["start"]
        near = [j for j in range(max(0, i-6), min(len(batches), i+7))
                if j != i and abs(batches[j][0]["start"]-t) < 1.4]
        if sum(len(shapes[j]) >= 2 for j in near) < max(2, .4*len(near)):
            continue
        if i+1 < len(batches) and shapes[i] & shapes[i+1]:
            added.extend(between_strokes(audio, frames, batch, batches[i+1],
                                         shapes[i] | shapes[i+1]))
        # An isolated, rapidly damped broadband hit between chords can
        # excite a short pitch ridge. Keep ringing or clearly pitched picks.
        if len(batch) == 1:
            repeated = any(j < i and batch[0]["midi"] in shapes[j] for j in near)
            if stroke_residue(audio, batch[0], repeated):
                muted.add(i)
                continue
        # A chord is evidence for possible pitches, never for a full sweep.
        peers = [j for j in near if shapes[i] & shapes[j] and
                 abs(batches[j][0]["start"]-t) < .65]
        if not peers:
            continue
        active = {e["midi"] for e in batch}
        other = [e for j in near for e in batches[j]]
        k = batch[0]["frame"]
        left, right = max(4, k-2), min(len(frames)-6, k+4)
        if left >= right:
            continue
        for pitch in sorted(set.union(*(shapes[j] for j in peers))-active):
            curve = frames[:, pitch+68]
            j = int(left+curve[left:right].argmax())
            onset = float(curve[j])
            if onset < .50 or onset <= curve[j-1] or onset < curve[j+1]:
                continue
            valley = max(curve[j-4:j].min(), curve[j+1:j+5].min())
            if onset-valley < .21:
                continue
            start = float(frames[j, 0])
            if start-last.get(pitch, -1) < .085 or any(
                    e["midi"] == pitch and abs(e["start"]-start) < .085 for e in other):
                continue
            ridge = frames[j:j+6, pitch-20]
            level = float(ridge.max())
            if level < .44 or np.count_nonzero(ridge > .32) < 4:
                continue
            octave = pitch-12 in active
            if any(pitch-m in (19, 24, 28, 31) for m in active):
                continue
            if octave:
                if (onset < .60 or level < .48 or
                        not independent_octave(audio, pitch, start)):
                    continue
            elif onset >= (.58 if len(shapes[i]) >= 2 else .65) and stroke_transient(audio, start):
                if not renewed_string(audio, pitch, start, active):
                    continue
            elif not phase_reset(audio, pitch, start):
                continue
            last[pitch] = start
            added.append(dict(start=start, frame=j, midi=pitch, onset=onset,
                              level=level, strength=.5*level+.4*onset+.08,
                              rise=level-float(frames[j-4:j, pitch-20].min()),
                              gain=1., strokeRepeat=True, recovered=True))
            if octave:
                added[-1]["independentPartials"] = True
    kept = [e for i,g in enumerate(batches) if i not in muted for e in g]
    return sorted(kept+added, key=lambda n: n["start"])


def repeat_strokes(audio, frames, events):
    """Revisit a fast second stroke even when no individual ridge dipped."""
    extra = []
    last_added = {}
    batches = group(events, .075)
    for i, batch in enumerate(batches):
        shape = {e["midi"] for e in batch if not e.get("recovered")}
        if len(shape) < 2:
            continue
        start = batch[0]["start"]
        nearby = [e for g in batches[i+1:i+7] for e in g if e["start"]-start < .42]
        left, right = np.searchsorted(frames[:, 0], [start+.10, start+.32])
        right = min(right, len(frames)-7)
        if left >= right:
            continue
        peaks = []
        for pitch in sorted(shape):
            curve = frames[:, pitch+68]
            j = int(left+curve[left:right].argmax())
            if curve[j] < .32 or curve[j] <= curve[j-1] or curve[j] < curve[j+1]:
                continue
            ridge = frames[j:j+7, pitch-20]
            if np.count_nonzero(ridge > .35) >= 4:
                peaks.append((j, pitch))
        partial = len(peaks) == 2
        if partial:
            # A return stroke can touch just two strings. Require a
            # preceding or following chord with the same pair, so an
            # isolated double stop cannot seed a strumming pattern.
            pair = {m for _, m in peaks}
            if not any(len(g) >= 3 and abs(g[0]["start"]-start) < 1.2 and
                       pair <= {e["midi"] for e in g if not e.get("recovered")}
                       for g in batches[max(0,i-4):i+5] if g is not batch):
                continue
        proposed = []
        for j, pitch in peaks:
            t = float(frames[j, 0])
            together = [p for k,p in peaks if abs(frames[k, 0]-t) < .04]
            if len(together) < (2 if partial else 3) or t-last_added.get(pitch, -1) < .09:
                continue
            if any(e["midi"] == pitch and abs(e["start"]-t) < .09 for e in batch+nearby):
                continue
            if any(e["midi"] not in shape and abs(e["start"]-t) < .06 for e in nearby):
                continue
            pos = round(t*RATE)
            if pos < 1600 or pos+1600 > len(audio):
                continue
            if not partial_reset(audio, pitch, pos, shape):
                continue
            level = float(frames[j:j+7, pitch-20].max())
            onset = float(frames[j, pitch+68])
            proposed.append(dict(start=t, frame=j, midi=pitch, level=level,
                              onset=onset, gain=1., rise=level-float(frames[j-6:j, pitch-20].min()),
                              strength=.5*level+.4*onset+.08, strokeRepeat=True,
                              independentPartials=True, recovered=True))
        if partial and proposed:
            middle = sum(e["start"] for e in proposed)/len(proposed)
            confirmed = {e["midi"] for e in nearby if abs(e["start"]-middle) < .04
                         and not e.get("recovered")}
            if (len(confirmed | {e["midi"] for e in proposed}) < 2 or
                    not stroke_transient(audio, middle)):
                continue
        for e in proposed:
            last_added[e["midi"]] = e["start"]
            extra.append(e)
    return sorted(events+extra, key=lambda n: n["start"])


def reject_locked_partials(audio, events, stereo):
    """A harmonic follows the lower string's phase even as it detunes."""
    kept = []
    for batch in group(events):
        if len(batch) != 2:
            kept.extend(batch)
            continue
        low, high = sorted(batch, key=lambda n: n["midi"])
        ratio = {12: 2, 19: 3, 24: 4}.get(high["midi"]-low["midi"])
        if (not ratio or high["level"] >= low["level"] or high.get("strokeRepeat")
                or high.get("innerOctave") or high.get("phaseReset")
                or abs(high["start"]-low["start"]) > .025
                or spatial_octave(stereo, high["midi"], high["start"])):
            kept.extend(batch)
            continue
        pos = round(max(low["start"], high["start"])*RATE)
        if pos+2048 > len(audio):
            kept.extend(batch)
            continue
        # Compare phase advance across overlapping windows, rather than
        # absolute phase (which depends on the instrument and microphone).
        windows = np.lib.stride_tricks.sliding_window_view(audio[pos:pos+2048], 1024)[::256]
        a, b = (windows @ _attack_basis(n["midi"]) for n in (low, high))
        relative = np.angle(b[1:]*b[:-1].conj() * (a[1:].conj()*a[:-1])**ratio)
        growth = partials(audio, high["midi"], high["start"])
        # Permit one noisy phase measurement near the pick, but not
        # sustained drift of more than about 3 Hz at a 16 ms hop.
        locked = np.median(abs(relative)) < .30 and abs(relative).max() < .55
        subordinate = high["level"]+.12 < low["level"]
        # A short muted bass can lose phase coherence in the last window.
        # Check the attack separately only for simultaneous weak upper ridges.
        short = (high["start"] == low["start"] and high["level"] < .5
                 and abs(a[-1]) < .5*max(abs(a))
                 and abs(relative[:3]).max() < .4 and np.median(abs(relative[:3])) < .2
                 and min(abs(a[:3])) > .25*max(abs(a))
                 and min(abs(b[:3])) > .25*max(abs(b))
                 and growth[1:].max() < .4*growth[0])
        if (locked and min(abs(a)) > .15*max(abs(a)) and min(abs(b)) > .15*max(abs(b))
                and growth[1:].max() < (.4 if subordinate else .2)*growth[0]):
            kept.append(low)
        else:
            # Short phase evidence alone must not redirect the hand path.
            # Suppress it only if the lower note also survives placement.
            if short:
                high["possiblePartialOf"] = low["midi"]
            kept.extend(batch)
    return kept


def repeated_grips(audio, frames, events):
    """Use neighbouring voicings to test weak attacks before fingering."""
    batches = group(events, .075)
    shapes = [{n["midi"] for n in g if not n.get("recovered")} for g in batches]
    result = []
    for i, batch in enumerate(batches):
        result.extend(batch)
        shape = shapes[i]
        if len(shape) < 2:
            continue
        t = batch[0]["start"]
        nearby = [j for j in range(max(0, i-8), min(len(batches), i+9))
                  if i != j and abs(batches[j][0]["start"]-t) < 1.8]
        # Never let a reconstructed stroke serve as its own evidence.
        peers = [j for j in nearby if len(shape & shapes[j]) >= 2]
        if not peers:
            continue
        k = batch[0]["frame"]
        left, right = max(1, k-2), min(len(frames)-7, k+5)
        if right <= left:
            continue
        active = {e["midi"]: e for e in batch}
        for pitch in sorted(set.union(*(shapes[j] for j in peers))):
            examples = [j for j in peers if pitch in shapes[j]]
            # Both neighbouring grips must agree before using a weaker
            # onset. Ignore distant occurrences across a chord change.
            surrounded = (any(i-3 <= j < i for j in examples) and
                          any(i < j <= i+3 for j in examples))
            double = (i-1 in examples and .105 <= t-batches[i-1][0]["start"] <= .32
                      and len(shapes[i-1]) >= 3 and shape <= shapes[i-1])
            if (len(examples) < 2 and not double) or any(
                    abs(n["start"]-t) < .09 and n["midi"] == pitch
                    for j in nearby for n in batches[j]):
                continue
            e = active.get(pitch)
            j = left+int(frames[left:right, pitch+68].argmax())
            onset = float(frames[j, pitch+68])
            ridge = frames[j:j+7, pitch-20]
            if (onset < (.24 if surrounded else .28 if double else .4)
                    or onset <= frames[j-1, pitch+68] or onset < frames[j+1, pitch+68]
                    or np.count_nonzero(ridge > (.16 if surrounded else .21)) < 3):
                continue
            start = float(frames[j, 0])
            growth = independent_growth(audio, pitch, start, shape)
            reset = (double and ridge.max() >= .48 and
                     not any(pitch-m in (12, 19, 24, 28, 31) for m in shape) and
                     phase_reset(audio, pitch, start))
            if not growth.any() and not reset:
                continue
            pos = round(start*RATE)
            if pos+1600 > len(audio):
                continue
            peak = abs(np.fft.rfft(audio[pos:pos+1600]*PICK_WINDOW)).max()
            # Quiet strings can be far below the loudest string. In a
            # repeated grip compare growth with their own previous level.
            renewed = False
            if surrounded and peak > 0 and growth.max() > .04*peak:
                before = abs(_partial_basis(pitch) @ audio[pos-1600:pos])
                renewed = (np.count_nonzero((growth > .025*peak) & (growth > before)) >= 2
                           or growth[0] > max(.08*peak, 2*before[0]))
            if peak <= 0 or (not (reset or renewed) and
                             (growth.max() < .10*peak or growth.sum() < .16*peak)):
                continue
            if any(n["midi"] == pitch and abs(n["start"]-start) < .09
                   for j in nearby for n in batches[j]):
                continue
            if e is not None:
                e["strokeRepeat"] = True
                e["independentPartials"] = True
            elif len(active) < 6:
                level = float(ridge.max())
                result.append(dict(start=start, midi=pitch, frame=j, onset=onset,
                                   level=level, gain=1., rise=level-float(frames[max(0,j-6):j,pitch-20].min()),
                                   strength=.5*level+.4*onset+.08, recovered=True,
                                   strokeRepeat=True, independentPartials=True))
    return sorted(result, key=lambda n: n["start"])


def independent_growth(audio, pitch, start, shape):
    """Keep only growing partials not shared with the rest of a grip."""
    growth = partials(audio, pitch, start)
    hz = 440*2**((pitch-69)/12)*np.arange(1, 6)
    for other in shape-{pitch}:
        fundamental = 440*2**((other-69)/12)
        growth[abs(hz-fundamental*np.maximum(1, np.rint(hz/fundamental))) < 14] = 0
    return growth


def stroke_evidence(audio, frames, events):
    """Revisit a stroke using other attacks in the same local voicing."""
    groups = group(events, .075)
    pitches = [{n["midi"] for n in g} for g in groups]
    result = []
    last = {}
    for i, batch in enumerate(groups):
        result.extend(batch)
        t = batch[0]["start"]
        near = [j for j in range(max(0, i-8), min(len(groups), i+9))
                if j != i and abs(groups[j][0]["start"]-t) < 1.65]
        peers = [j for j in near if len(pitches[j]) >= 2 and pitches[j] & pitches[i]]
        if len(peers) < 2 or (len(batch) < 3 and len(peers) < .35*len(near)):
            continue
        k = batch[0]["frame"]
        left, right = max(1, k-3), min(k+5, len(frames)-7)
        if right <= left:
            continue
        onset = frames[left:right, 102:157].max(axis=0)
        if np.count_nonzero(onset > .4) < 2:
            continue
        votes = defaultdict(int)
        for j in peers:
            for pitch in pitches[j]:
                votes[pitch] += 1
        # Sustained strings need not dip to silence between two strokes.
        # A renewed peak in their own band is still required.
        def shared_partial(pitch):
            return any(abs(m-pitch) in (12, 19, 24, 28, 31) for m in pitches[i])

        for n in batch:
            if shared_partial(n["midi"]):
                continue
            if votes[n["midi"]] >= 2 and n["onset"] >= .5:
                n["strokeRepeat"] = True
            # At a chord change there may be only one later instance.
            # Several simultaneous, distinct onsets with their own partials
            # also establish a grip, even while the previous chord rings.
            elif len(pitches[i]) >= 3 and votes[n["midi"]] and n["onset"] >= .65:
                growth = partials(audio, n["midi"], n["start"])
                if np.count_nonzero(growth > .25*growth.max()) >= 2:
                    n["strokeRepeat"] = True
        for pitch, count in votes.items():
            if (count < 2 or pitch in pitches[i] or onset[pitch-34] < .32 or
                    any(pitch in pitches[j] and abs(groups[j][0]["start"]-t) < .13
                        for j in near)):
                continue
            # Look for a missing string between two statements of a grip.
            # A repeated shape is a hypothesis, not an instruction to fill it.
            examples = [j for j in peers if pitch in pitches[j]]
            bracketed = (examples[0] < i < examples[-1] and
                         any(pitches[a] & pitches[b] & pitches[i]
                             for a in examples if a < i for b in examples if b > i))
            if shared_partial(pitch) or (not bracketed and onset[pitch-34] < .48):
                continue
            j = left+int(frames[left:right, pitch+68].argmax())
            peak = float(frames[j, pitch+68])
            if peak <= frames[j-1, pitch+68] or peak < frames[j+1, pitch+68]:
                continue
            ridge = frames[j:j+7, pitch-20]
            level = float(ridge.max())
            if level < .3 or np.count_nonzero(ridge > .24) < 3:
                continue
            start = float(frames[j, 0])
            if start-last.get(pitch, -1.) < .13:
                continue
            growth = partials(audio, pitch, start)
            if growth.max() <= 0:
                continue
            pos = round(start*RATE)
            scale = abs(np.fft.rfft(audio[pos:pos+1600]*PICK_WINDOW)).max()
            if scale <= 0 or growth.sum() < .20*scale:
                continue
            if growth[0] < .08*scale and growth[2] < .10*scale:
                continue
            if peak < .48 and (level < .4 or growth[0] < .15*scale):
                continue
            last[pitch] = start
            result.append(dict(start=start, frame=j, midi=pitch, level=level,
                               onset=peak, gain=1., rise=level-float(frames[max(0,j-6):j,pitch-20].min()),
                               strength=.5*level+.4*peak+.08, strokeRepeat=True, recovered=True))
    return sorted(result, key=lambda n: n["start"])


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


def harmonic_attack(stereo, time, pitch):
    """Look for a local break in phase prediction on the string's harmonics."""
    from numpy.fft import rfft

    start = round(time * RATE) - 1792
    if start < 0 or start + 3584 > len(stereo):
        return False
    windows = np.lib.stride_tricks.sliding_window_view(
        stereo[start : start + 3584], 1024, axis=0
    )[::160]
    bins = np.rint(
        440 * 2 ** ((pitch - 69) / 12) * 2048 / 16000 * np.arange(1, 9)
    ).astype(int)
    bins = bins[bins < 1024]
    z = rfft(windows * np.hanning(1024).astype("f"), 2048)[:, :, bins]
    prev = z[1:-1]
    step = prev * z[:-2].conj()
    predicted = prev * step / (abs(step) + 1e-10)
    change = abs(z[2:] - predicted) * (abs(z[2:]) > abs(prev))
    novelty = np.linalg.norm(change, axis=1)
    local = novelty[5:11].sum(1)
    background = np.concatenate([novelty[:5], novelty[11:]]).mean(0)
    peak = novelty[5 + local.argmax()]
    # Tiny periodic FFT leakage on a stable string can also exceed
    # its own near-zero background. Compare to the local partials too.
    floor = 0.01 * np.linalg.norm(z, axis=1).max()
    return bool(
        peak.sum() > 2 * background.sum()
        and np.count_nonzero(peak > np.maximum(2 * background, floor)) >= 3
    )


def ringing_end(stereo, start, end, pitch, limit):
    """Follow a decaying string into an attack-free interval."""
    if min(end - start, limit - end) < 0.4:
        return end
    rate = 16000
    hop = 800
    width = 3200
    stop = round(end * rate)
    # Include the last 250 ms as the reference for this release.
    clip = stereo[stop - 5 * hop : round(limit * rate)]
    if len(clip) < width + hop:
        return end
    windows = np.lib.stride_tricks.sliding_window_view(clip, width, axis=0)[::hop]
    hz = 440 * 2 ** ((pitch - 69) / 12)
    bins = np.rint(hz * np.arange(1, 6) * 4096 / rate).astype(int)
    bins = bins[bins < 2040]
    if len(bins) < 2:
        return end
    from numpy.fft import rfft

    taper = np.hanning(width).astype("f")
    for i in range(0, len(windows), 32):
        spec = abs(rfft(windows[i : i + 32] * taper, 4096)).max(axis=1)
        partials = spec[:, bins[:, None] + np.arange(-2, 3)].max(2)
        sides = spec[:, bins[:, None] + np.array([-6, 6])].max(2)
        peak = spec.max(1)
        if i == 0:
            ref = partials[:2].mean(0)
            # Two clear peaks must already be present before the release.
            keep = (ref > 0.07 * peak[:2].max()) & (ref > 2 * sides[:2].mean(0))
            if keep.sum() < 2:
                return end
            prior = np.linalg.norm(ref[keep])
        for j, row in enumerate(partials):
            at = end + (i + j - 3) * hop / rate
            active = (
                keep
                & (row > 0.02 * ref)
                & (row > 2 * sides[j])
                & (row > 0.06 * peak[j])
            )
            energy = np.linalg.norm(row[keep])
            if active.sum() < 2 or energy > 1.5 * prior:
                return max(end, at) if at - end >= 0.15 else end
            prior = 0.75 * prior + 0.25 * energy
    return min(limit, at + hop / rate)


def decay_picks(events, frames, stereo):
    """Check sustained chords on a 50 ms clock independent of the pitch model hop."""
    n = min(len(stereo)//800, int(frames[-1, 0]*20))
    if n < 40 or not events:
        return events
    edges = np.searchsorted(frames[:, 0], np.arange(n+1)/20)
    floor = np.minimum.reduceat(frames[:edges[-1], 1:89], edges[:-1], axis=0)
    # Only scan windows with three continuous strings. Avoid a full 3-D rolling array.
    runs = np.zeros(88, int)
    starts = []
    for j, row in enumerate(floor):
        runs = (runs+1)*(row >= .65)
        if np.count_nonzero(runs >= 40) >= 3:
            starts.append(j-39)
    if not starts:
        return events
    strokes = {int(g[0]["start"]*20) for g in group(events) if len(g) >= 3}
    energy = np.zeros((n, 2))
    blocks = stereo[:800*n].reshape(n, 800, -1)
    ids = np.unique(np.array(starts)[:, None]+np.arange(40))
    for k in range(0, len(ids), 64):
        ix = ids[k:k+64]
        x = blocks[ix]
        energy[ix, 0] = np.linalg.norm(x, axis=(1, 2))
        energy[ix, 1] = np.linalg.norm(np.diff(x, axis=1), axis=(1, 2))
    decay = np.zeros(n, bool)
    for j in starts:
        if not strokes.isdisjoint(range(j, j+40)):
            continue
        voices = floor[j:j+40]
        if np.any((voices.max(0) > .75) & (voices.min(0) < .2)):
            continue
        level = energy[j:j+40]
        smooth = level[1:]+level[:-1]
        if (np.all(level[-5:].mean(0) < .72*level[:5].mean(0))
                and np.all(smooth[2:] <= 1.28*smooth[:-2])):
            decay[j+2:j+38] = True
    last, kept = {}, []
    for e in events:
        k, pitch = e["frame"], e["midi"]
        j = int(e["start"]*20)
        prev = last.get(pitch)
        if (j < n and decay[j] and prev is not None and k-prev >= 8
                and frames[prev+5:k+4, pitch-20].min() >= .62
                and frames[k-3:k+4, pitch+68].max() < .7
                and np.all(energy[j:j+2].mean(0) <= 1.15*energy[j-2:j].mean(0))
                and not harmonic_attack(stereo, e["start"], pitch)):
            continue
        last[pitch] = k
        kept.append(e)
    return kept


def follow_strings(notes, stereo, attacks, duration):
    """A detected release may be early. Never extend through another attack."""
    for note in notes:
        start, end = note["start"], note["end"]
        if end-start < .4:
            continue
        i = attacks.searchsorted(end)
        limit = min(duration, attacks[i]) if i < len(attacks) else duration
        stop = ringing_end(stereo, start, end, note["midi"], limit)
        if stop > end:
            extension = dict(note, start=end, end=float(stop))
            if fits_sustain(extension, notes, []):
                note["end"] = float(stop)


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
                # A high melody alone is weak evidence for a capo.
                # Saturate the fret cost once the hand leaves first position.
                cost += mass*(min((min(f, 5)*.04 if f else -.30) for f in frets) if frets else 14.)
            cost /= sum(counts.values())
            cost += .025*capo+.035*abs(base[1]-45)+.10*(base not in tunings[:6])
            options.append(dict(tuning=list(base), capo=capo, cost=round(cost, 5)))
    options.sort(key=lambda o: o["cost"])
    # An isolated high melody rarely determines a capo. Fall back to
    # standard if its cost is close and it can reach the observed bass.
    standard = next(o for o in options if o["tuning"] == list(STANDARD) and not o["capo"])
    if standard["cost"] <= options[0]["cost"]+.10 and min(counts) >= STANDARD[0]:
        options.remove(standard)
        options.insert(0, standard)
    # A lower tuning with a compensating capo can consume the second
    # search slot without offering a single different open pitch.
    unique = {}
    for option in options:
        key = tuple(p+option["capo"] for p in option["tuning"])
        unique.setdefault(key, option)
        if len(unique) == 4:
            break
    return list(unique.values())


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


def grip_anchors(history, start):
    """Remember the last fretted shapes independently of acoustic release."""
    anchors = {}
    for _ in range(3):
        if not history:
            break
        history, attack, _held = history
        if not attack:
            continue
        age = start-attack[0][0]["start"]
        if age > .75:
            break
        for event, string, fret, tap in attack:
            if not tap:
                anchors.setdefault(event["midi"], (string, fret, age))
        if len(attack) >= 3:
            break
    return anchors


def solve(events, frames, setup):
    # State = score, sounding (fret, estimated release) on each string,
    # hand anchor, last attack, linked history. Keep alternate placements.
    opened = [v+setup["capo"] for v in setup["tuning"]]
    states = [(0., ((-1, 0.),)*6, 0, -1., None)]
    batches = group(events)
    for i, batch in enumerate(batches):
        start = batch[0]["start"]
        near = [g for g in batches[max(0,i-5):i+6] if abs(g[0]["start"]-start) < 1.4]
        chord_run = (len(batch) >= 2 and
                     sum(len(g) >= 2 for g in near) >= max(3, .5*len(near)))
        anchors = ({id(history): grip_anchors(history, start) for *_,history in states}
                   if chord_run else {})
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
            if harmonic and not (event.get("innerOctave") or event.get("independentPartials")
                                 or event.get("pitchSupport")):
                confidence -= penalty
            if (event["gain"] < 1.1 and event["rise"] < .28 and
                    not event.get("recovered") and not event.get("partialAttack") and
                    not event.get("phaseReset") and not event.get("strokeRepeat")):
                confidence -= .30
            supported = event.get("pitchSupport") or event.get("independentPartials") or (
                event["rise"] >= .35 and event["onset"] >= .6 and not harmonic)
            placements = [(-1, -1)]+event["positions"]
            for score, held, anchor, last, history, assigned, mask in beam:
                prior = anchors[id(history)].get(event["midi"]) if chord_run else None
                active = [pair if pair[1] > start else (-1, 0.) for pair in held]
                within_grip = supported and any(item[2] > 0 for item in assigned)
                previous = hand(tuple(f for f, _ in active)) if assigned and supported else None
                for string, fret in placements:
                    if string < 0:
                        choice = (score, held, anchor, last, history, assigned, mask)
                    else:
                        if mask & (1 << string):
                            continue
                        repeat = held[string][0] == fret and (
                            event.get("strokeRepeat") or event.get("phaseReset") or
                            (event["onset"] >= .65 and event["gain"] >= 1.5))
                        # Prefer a compact position over a sequence of
                        # unrelated low frets. Crowding increases above
                        # the octave, especially for chordal playing.
                        penalty = .025*max(0, fret+setup["capo"]-12)
                        # Keep the low-position prior for uncertain
                        # candidates without independent attack evidence.
                        if not supported and event["strength"] < .65:
                            penalty += .023*fret
                        penalty += (.04 if repeat else .25)*(held[string][1] > start+.06)
                        if chord_run:
                            if prior and string == prior[0]:
                                penalty -= .15*(1-prior[2]/.9)
                            if assigned:
                                # A partial stroke may skip muted strings.
                                # Prefer a compact sweep when two placements
                                # explain the same pitches equally well.
                                distance = min(abs(string-s) for _,s,_,_ in assigned)
                                penalty += .065*(distance-1)
                                if fret and any(f == 0 for _,_,f,_ in assigned):
                                    penalty += .035*max(0, fret-4)
                                if not fret:
                                    penalty += .035*max(0, max(f for _,_,f,_ in assigned)-4)
                        # Crossed voicings are possible, but don't prefer
                        # a high stopped note below an open string to a
                        # compact grip covering adjacent strings.
                        if assigned and any((string-s)*(event["midi"]-n["midi"]) < 0
                                            for n,s,_,_ in assigned):
                            penalty += .24
                        if not assigned and history and len(history[1]) == 1:
                            prev, s, _, _ = history[1][0]
                            interval = event["midi"]-prev["midi"]
                            if start-prev["start"] < .5:
                                if (string-s)*interval < 0:
                                    penalty += .13
                                elif abs(interval) <= 2 and s != string:
                                    penalty += .05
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
                        # Simultaneously fretted strings share a hand
                        # position. Their span has already passed hand().
                        # A finger can reach several frets without moving
                        # the entire hand. Keep the nearest feasible index
                        # position instead of following the last finger.
                        fretted = [v for v, _ in sounding if v > 0]
                        position = anchor
                        shifted = fret > 0 and not tap
                        if shifted:
                            lo, hi = min(fretted), max(fretted)
                            position = min(lo, max(1, hi-3, anchor))
                            # Fret spacing halves over one octave.
                            penalty += .035*(hi-lo)*2**(-(lo+setup["capo"])/12)
                        move = abs(position-anchor) if anchor and shifted and not within_grip else 0
                        available = 3+min(.6, max(0, start-last))*24
                        if move > available+3 and not tap:
                            continue
                        penalty += .05*move+.17*max(0, move-available)
                        if fingers:
                            cost = .025*fingers[0]+.01*len(fingers[1])
                            if previous:
                                cost -= .025*previous[0]+.01*len(previous[1])
                            penalty += max(0., cost)
                        gain = 2.6*(confidence-.33)-penalty
                        choice = (score+gain, tuple(sounding), position,
                                  start if shifted else last, history, assigned+((event,string,fret,tap),), locked)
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


def continuous_pick(audio, pitch, start):
    """Reject a second onset peak only when the local carrier keeps ringing."""
    pos = round(start*RATE)
    size = 512
    if pos < 2*size or pos+2*size > len(audio):
        return False
    window, basis = _reset_basis(pitch, size)
    block = audio[pos-2*size:pos+2*size].reshape(4, size)*window
    carrier = (block*basis).sum(axis=1)
    energy = abs(carrier)
    if energy.min() <= .35*abs(np.fft.rfft(block)).max():
        return False
    steps = carrier[1:]*carrier[:-1].conj()
    drift = abs(np.angle(steps[1]*steps[::2].conj()))
    return bool(drift.max() < .45 and energy[2:].max() < 1.25*energy[:2].min())


def distinct_attacks(notes, audio, frames):
    """Reject a second peak on the same broad onset after both pass pitch checks."""
    last = {}
    kept = []
    placed = {(n["start"], n["midi"]) for n in notes}
    for n in notes:
        if (n["start"], n.get("possiblePartialOf")) in placed:
            continue
        pitch = n["midi"]
        prev = last.get(pitch)
        if prev and n["start"]-prev["start"] < .12:
            curve = frames[prev["frame"]:n["frame"]+1,pitch+68]
            if (curve.min() > .65*min(prev["onset"], n["onset"]) and
                    (n["gain"] < 2 or (prev["string"] == n["string"] and
                     abs(prev["ridgeEnd"]-n["ridgeEnd"]) < .012 and
                     continuous_pick(audio, pitch, n["start"]))) and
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
            if (e["frame"], m) in accepted or e["onset"] < .55:
                continue
            if not e.get("independentPartials") and (e["gain"] < 2 or e["rise"] < .2):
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
                # A ridge can extend through the next pick. Cap only the
                # proposed note, leaving all accepted attacks untouched.
                later = [n["start"] for other in near for n in other
                         if n["string"] == match["string"] and n["start"] > addition["start"]]
                if later:
                    addition["end"] = min(addition["end"], min(later))
                if addition["end"]-addition["start"] < .07:
                    continue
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
        # The shortlist assumes every pitch can use the cheapest
        # string. Reconcile it with the actual playable assignments.
        opened = [p+setup["capo"] for p in setup["tuning"]]
        missed_opens = sum(n["strength"]**2 for n in notes
                            if n["fret"] and n["midi"] in opened)
        fit = (setup["cost"]+.015*setup["capo"]+1.4*(1-retained)
               +(releases+.30*missed_opens)/mass)
        setup["pathCost"] = round(fit, 5)
        results.append((fit, setup, notes))
    _, setup, notes = min(results, key=lambda row: row[0])
    return setup, [o for o in options if o is not setup], restore_grip_notes(events, notes)
