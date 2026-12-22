"""Guitar arrangement of the sung line and transcribed percussion."""

import csv

import numpy as np
from band_performance import refine_strokes, unique_hats
from direct_voice import align
from drum_score import align as align_drums, detect, durations, envelopes, score_hits, snare_resonances
from performance_passes import TUNING, finger, separate_attacks
from pulse import PPQ
from scipy.signal import resample_poly
from score_xml import attributes, write_drums, write_vocals


def vocal_tuning(events):
    """Keep the sung register by lowering only the virtual guitar's sixth string."""
    low = min((e["midi"] for e in events), default=TUNING[0])
    return (min(low, TUNING[0]), *TUNING[1:])


def transcribe_bass(raw):
    from bass_score import detect as bass_notes
    return bass_notes(resample_poly(raw, 160, 441))


def _check_ride_side(attacks, channels, hat, hat_contact):
    """Reject opposite-side bleed only when the kit has a stable ride side."""
    def position(i, j):
        left, right = channels[i:j].sum(0)
        delta = left-right if hat == 0 else right-left
        return delta/(left+right+1e-9)

    # The ride region starts three pan bins from centre. Its strong,
    # isolated attacks must show a consistent bias before using direction.
    contacts = [i for i, lane, strength in attacks
                if lane == 6 and strength >= 1 and not hat_contact[i]]
    if len(contacts) < 4 or np.median([position(i-1, i+2) for i in contacts]) <= 3/50:
        return attacks
    # A simultaneous hat may mask either the attack or its decay.
    return [(i, lane, strength) for i, lane, strength in attacks
            if lane != 6 or hat_contact[i] or position(i-1, i+2) > 0 or position(i+2, i+6) > 0]


def stereo_cymbals(raw, *, channels=None):
    """Locate distinct off-centre sources in phase-coherent treble bins."""
    count = len(raw) // 441
    if count < 30:
        return []
    window = np.hanning(441).astype("f")[:, None]
    energy = np.zeros((count, 51), dtype="f")
    if channels is None:
        channels = np.empty((count, 2), dtype="f")
    balance = np.empty(count, dtype="f")
    for i in range(0, count, 512):
        block = raw[i*441:min(count, i+512)*441].reshape(-1, 441, 2)
        spectrum = np.fft.rfft(block*window, axis=1)
        power = abs(spectrum[:, :165])**2
        balance[i:i+len(block)] = power[:, 85:].sum((1, 2)) - .25*power[:, 4:45].sum((1, 2))
        left, right = spectrum[:, 85:165].transpose(2, 0, 1)
        channels[i:i+len(block)] = power[:, 85:].sum(axis=1)
        pan = (left-right)/(left+right+1e-9)
        weight = abs(left+right)**2 * np.maximum(0, 1-10*abs(pan.imag))
        bins = np.clip(np.rint(pan.real*50), -25, 25).astype(int)+25
        bins += 51*np.arange(len(block))[:, None]
        histogram = np.bincount(bins.ravel(), weight.ravel(), minlength=51*len(block))
        energy[i:i+len(block)] = histogram.reshape(-1, 51)
    sources = [energy[:, 1:22][:, ::-1], energy[:, 29:50]]
    total = energy[:, 1:50].sum()
    if total <= 0:
        return []
    side = np.array([s.sum(0) for s in sources])
    outer = side[:, 7:].sum(1)
    hat = outer.argmax()
    # Require a distinct outer peak, not just the shoulder of a centred hit.
    if (outer[hat] < max(.1*total, 1.25*outer[1-hat])
            or side[hat, 7:12].sum() >= side[hat, 11:16].sum()):
        return []
    attacks = []
    hat_contact = np.zeros(count, dtype=bool)
    for lane, values in ((3, sources[hat][:, 7:]), (6, sources[1-hat][:, :8])):
        if lane == 6 and side[1-hat].sum() < .05*total:
            continue
        a = np.sqrt(values.sum(1))
        smooth = np.convolve(a, [.25, .5, .25], "same")
        prior = np.convolve(np.pad(smooth, (6, 0)), np.ones(4)/4, "valid")[:count]
        rise = smooth-prior
        scale = np.percentile(rise, 99)
        if scale <= 0:
            continue
        peaks = np.flatnonzero((rise[1:-1] >= rise[:-2]) & (rise[1:-1] > rise[2:])
                               & (rise[1:-1] > .15*scale) & (rise[1:-1] > .55*smooth[1:-1]))+1
        used = np.zeros(count, bool)
        for i in peaks[np.argsort(-rise[peaks])]:
            if used[i] or i < 4 or i+5 >= count:
                continue
            used[max(0, i-5):i+6] = True
            if lane == 3 and values[i-1:i+2].sum() < .4*sources[1-hat][i-1:i+2].sum():
                continue
            if lane == 3:
                hat_contact[i-3:i+4] = True
            elif (not hat_contact[i] and rise[i] < .5*scale
                  and balance[i-1:i+3].sum() < 0):
                # A weak side transient dominated by the drum body can be
                # snare/tom bleed. An independent hat can mask a real ride.
                continue
            attacks.append((i, lane, max(.2, float(rise[i]/scale))))
    checked = _check_ride_side(attacks, channels, hat, hat_contact)
    return sorted((i/100, lane, strength) for i, lane, strength in checked)


def spatial_strokes(hits, attacks, grid):
    if not attacks:
        return
    hats = np.array([t for t, k, _ in attacks if k == 3])
    rides = np.array([t for t, k, _ in attacks if k == 6])
    if len(hats) < 4:
        return
    # Require independent onsets on both sides before adding a second voice.
    ix = np.searchsorted(hats, rides)
    padded = np.r_[-np.inf, hats, np.inf]
    separate = np.minimum(rides-padded[ix], padded[ix+1]-rides) > .04
    dual = len(rides) >= 4 and separate.sum() >= len(rides)/3
    occupied = {(h["tick"], h["lane"]) for h in hits}
    if not len(rides):
        for h in hits:
            if h["lane"] == 6 and (h["tick"], 3) not in occupied and np.min(abs(hats-h["start"])) < .05:
                h["lane"] = 3
    occupied = {(h["tick"], h["lane"]) for h in hits}
    times = {k: np.array([h["start"] for h in hits if h["lane"] in (k, 4, 5)])
             for k in (3, 6)}
    # Align each source separately so simultaneous cymbals survive quantization.
    for h in (note for lane in ((3, 6) if dual else (3,))
              for note in align_drums([a for a in attacks if a[1] == lane], grid)):
        key = h["tick"], h["lane"]
        if key in occupied or np.any(abs(times[h["lane"]]-h["start"]) < .05):
            continue
        occupied.add(key)
        hits.append(h)
    hits.sort(key=lambda h: (h["tick"], h["lane"]))
    last = grid["bars"][-1]
    durations(hits, grid["pulseTicks"], last["tick"]+last["ticks"])


def crash_resonances(hits, audio, grid):
    """Recover crashes obscured by a kick using the kit's sustained partials."""
    rate = 16000
    metal = {}
    doubles = set()
    for hit in hits:
        if hit["lane"] >= 3:
            tick = hit["tick"]
            if tick in metal:
                doubles.add(tick)
            metal[tick] = hit
    kicks = [h for h in hits if h["lane"] == 0 and h["tick"] not in doubles
             and .15 <= h["start"] <= len(audio)/rate-.45]
    lanes = np.array([metal[h["tick"]]["lane"] if h["tick"] in metal else 0 for h in kicks])
    refs = np.flatnonzero(lanes == 5)
    if not len(refs):
        return
    others = np.flatnonzero((lanes != 5) & (lanes != 0))
    window = np.hanning(1024).astype("f")
    smooth = np.ones(17, dtype="f")/17
    profiles = np.empty((len(kicks), 410), dtype="f")
    for j, kick in enumerate(kicks):
        i = round(kick["start"]*rate)
        frames = np.lib.stride_tricks.sliding_window_view(audio[i-2400:i+7200], 1024)[::320]
        spectrum = abs(np.fft.rfft(frames*window, axis=1))[:, 90:500]
        # Ignore the beater. Require the new resonances to survive subsequent
        # stick attacks in the quietest quarter of the 200–450 ms tail.
        baseline = spectrum[:5].mean(0)
        ring = spectrum[9:16].mean(0)
        late = np.percentile(spectrum[16:], 25, axis=0)
        rise = np.maximum(0, np.minimum(ring, 2*late)-baseline)
        profiles[j] = np.maximum(0, rise-np.convolve(rise, smooth, "same"))
    gains = np.linalg.norm(profiles, axis=1)
    profiles /= np.maximum(gains[:, None], 1e-7)
    examples = profiles[refs]
    compared = others[::max(1, (len(others)+511)//512)]
    alternatives = profiles[compared]
    added = False
    for j in np.flatnonzero((lanes != 5) & (lanes != 3)):
        similarity = examples @ profiles[j]
        match = (similarity > .55) & (gains[j] > .35*gains[refs])
        if not match.any():
            continue
        if len(compared):
            competing = alternatives @ profiles[j]
            competing[compared == j] = 0
            if similarity[match].max() < competing.max()+.05:
                continue
        kick = kicks[j]
        if lanes[j]:
            metal[kick["tick"]]["lane"] = 5
        else:
            relative = gains[j]/np.median(gains[refs[match]])
            velocity = min(127, max(1, round(96*np.sqrt(relative))))
            hits.append(dict(kick, lane=5, velocity=velocity))
            added = True
    if added:
        hits.sort(key=lambda h: (h["tick"], h["lane"]))
        last = grid["bars"][-1]
        durations(hits, grid["pulseTicks"], last["tick"]+last["ticks"])


def cymbal_resonances(hits, audio):
    """Identify a surface by repeated spectral peaks after stick contact."""
    rate = 16000
    rows = [h for h in hits if h["lane"] >= 3 and .1 <= h["start"] <= len(audio)/rate-.18]
    if len(rows) < 12:
        return
    times = np.array([h["start"] for h in rows])
    drums = np.r_[-np.inf, sorted(h["start"] for h in hits if h["lane"] < 3), np.inf]
    ix = drums.searchsorted(times)
    # Learn only from exposed cymbals, never from a loud snare or kick.
    refs = np.flatnonzero(np.minimum(drums[ix]-times, times-drums[ix-1]) > .04)
    if len(refs) < 5:
        return
    # Bound the cost on long songs. Keep the entire song represented.
    refs = refs[::max(1, (len(refs)+511)//512)]
    window = np.hanning(640).astype("f")
    smooth = np.ones(15, dtype="f")/15
    vectors = np.zeros((len(times), 230), dtype="f")
    for j, at in enumerate(times):
        i = round(at*rate)
        frames = np.lib.stride_tricks.sliding_window_view(audio[i-1600:i+2880], 640)[::320]
        # Ignore the initial click and subtract the previous cymbal wash.
        spectrum = abs(np.fft.rfft(frames*window, axis=1))[:, 80:310]
        rise = np.maximum(0, spectrum[6:10].mean(0)-spectrum[:4].mean(0))
        peaks = np.maximum(0, rise-np.convolve(rise, smooth, "same"))
        vectors[j] = peaks/max(1e-6, np.linalg.norm(peaks))

    labels = np.array([h["lane"] for h in rows])
    examples = vectors[refs]
    occupied = {(h["tick"], h["lane"]) for h in hits}
    for i, h in enumerate(rows):
        if h["lane"] == 5:
            continue
        similarity = examples @ vectors[i]
        similarity[abs(times[refs]-times[i]) < .05] = 0
        best = np.argpartition(-similarity, 3)[:3]
        if similarity[best].min() < .55:
            continue
        votes = labels[refs[best]]
        lane = int(votes[0])
        if lane == 5 or not np.all(votes == lane) or (h["tick"], lane) in occupied:
            continue
        occupied.add((h["tick"], lane))
        h["lane"] = lane


def faint_cymbals(hits, energy, grid):
    """Match isolated weak transients to the current kit's bright attacks."""
    metal = sorted((h["start"], h["lane"]) for h in hits if h["lane"] >= 3)
    if len(energy) < 50 or len(metal) < 4:
        return
    treble = energy[:, 2:]
    prior = np.maximum(np.roll(treble, 3, axis=0), np.roll(treble, 4, axis=0))
    flux = np.linalg.norm(np.maximum(0, treble-prior), axis=1)
    scale = np.percentile(flux, 99)
    if scale <= 1e-6:
        return
    peaks = np.flatnonzero((flux > .05*scale) & (flux > np.roll(flux, 1))
                           & (flux >= np.roll(flux, -1)))
    peaks = peaks[(peaks > 5) & (peaks < len(energy)-15)]
    times = peaks*.01

    def nearest(starts):
        padded = np.r_[-np.inf, starts, np.inf]
        ix = padded.searchsorted(times)
        ix -= times-padded[ix-1] <= padded[ix]-times
        return abs(times-padded[ix]), ix-1

    distance, index = nearest([t for t, _ in metal])
    clear = nearest([h["start"] for h in hits if h["lane"] < 3])[0] > .05
    # One reference per physical stroke, even for a multi-peak attack.
    refs = np.flatnonzero((distance < .025) & clear)
    refs = refs[np.argsort(-flux[peaks[refs]])]
    refs = refs[np.unique(index[refs], return_index=True)[1]]
    if len(refs) < 4:
        return
    lanes = np.array([metal[index[j]][1] for j in refs])
    floor = energy[peaks[:, None]-np.arange(2, 5)].mean(1)
    # Preserve spectral shape and relative decay, independent of velocity.
    profiles = np.hstack([np.maximum(0, energy[peaks[:, None]+np.arange(a, b)].mean(1)-floor)
                          for a, b in ((0, 2), (2, 5), (5, 10))])
    profiles /= np.maximum(1e-7, np.linalg.norm(profiles, axis=1, keepdims=True))
    examples = profiles[refs]
    # Separation bleed can share the kit's spectral shape in quiet passages.
    # Reject transients over 26 dB below the song's bright cymbal peaks.
    bright = np.linalg.norm(energy[:, 3:], axis=1)
    floor_level = .05*np.percentile(bright, 99.5)
    candidates = []
    strength = {}
    for j in np.flatnonzero((distance > .06) & clear):
        i = peaks[j]
        if bright[i:i+3].max() < floor_level:
            continue
        if flux[i] < flux[i-5:i+6].max() or flux[i] < .5*np.linalg.norm(treble[i]):
            continue
        similarity = examples @ profiles[j]
        best = np.argpartition(-similarity, 3)[:3]
        if similarity[best].min() < .9:
            continue
        lane = int(np.bincount(lanes[best]).argmax())
        if lane not in (3, 6) or np.sum(lanes[best] == lane) < 2:
            continue
        at = float(times[j])
        strength[at] = float(flux[i]/scale)
        # Timbre agreement supports alignment. Keep the actual soft velocity.
        candidates.append((at, lane, max(.2, strength[at])))
    taken = {h["tick"] for h in hits if h["lane"] >= 3}
    for hit in align_drums(candidates, grid):
        if hit["tick"] not in taken:
            hit["velocity"] = min(127, round(112*strength[hit["start"]]**.55))
            hits.append(hit)
            taken.add(hit["tick"])
    if candidates:
        hits.sort(key=lambda h: (h["tick"], h["lane"]))
        last = grid["bars"][-1]
        durations(hits, grid["pulseTicks"], last["tick"]+last["ticks"])


def snare_decay(hits, energy):
    """Separate ringing snare wires from an open hat on the same stroke."""
    snares = [h for h in hits if h["lane"] == 1]
    if len(snares) < 8:
        return
    hats = {h["tick"]: h for h in hits if h["lane"] in (3, 4)}
    samples = []
    for drum in snares:
        i = round(drum["start"] * 100)
        if i < 5 or i + 15 > len(energy):
            continue
        attack = energy[i-2:i+5].max(0)
        level = np.linalg.norm(attack[:2])
        if level < 1e-6:
            continue
        tail = energy[i+5:i+15, 3:].mean(0)
        samples.append((drum, np.linalg.norm(attack[3:]) / level, tail / level))
    if len(samples) < 8:
        return
    peak = np.median([a for _, a, _ in samples])
    ring = np.linalg.norm(np.median([b for _, _, b in samples], axis=0))
    if min(peak, ring) < 1e-6:
        return
    for drum, attack, tail in samples:
        hat = hats.get(drum["tick"])
        if not hat or abs(hat["start"] - drum["start"]) > .04:
            continue
        sustain = np.linalg.norm(tail)
        if sustain < 1.5 * ring and sustain < .75 * attack:
            hat["lane"] = 3
        elif sustain > 2 * ring and attack > 1.5 * peak and sustain > .4 * attack:
            hat["lane"] = 4


def crash_accents(hits, energy):
    """Recover a broadband cymbal bloom masked by a kick transient."""
    if len(energy) < 45:
        return
    scale = np.percentile(energy, 95, axis=0)
    if scale.min() < .001:
        return
    bands = energy / scale
    metal = {h["tick"]: h for h in hits if h["lane"] >= 3}
    for hit in list(hits):
        if hit["lane"] != 0:
            continue
        tick = hit["tick"]
        i = round(hit["start"] * 100)
        if i < 0 or i + 45 > len(bands):
            continue
        # Percentiles follow the wash underneath subsequent stick attacks.
        floor = np.percentile(bands[max(0, i-45):i-2], 15, axis=0) if i > 4 else 0.
        bloom = np.percentile(bands[i+5:i+22], 25, axis=0)
        if np.median(bloom) < .2 or np.median(bloom / (floor + .05)) < 2:
            continue
        if np.median(bands[i:i+6].mean(0) / (bloom + .01)) < .5:
            continue
        tail = np.percentile(bands[i+20:i+45], 15, axis=0)
        if np.median(tail - .9*floor) < .15 or np.median(tail / (bloom + .01)) < .45:
            continue
        current = metal.get(tick)
        if current:
            if current["lane"] == 4:
                # Respect a pedal cutoff unless the wash clearly survives it.
                if i + 60 > len(bands):
                    continue
                late = np.percentile(bands[i+30:i+60], 10, axis=0)
                if np.median(late / (bloom + .01)) < .4:
                    continue
            current["lane"] = 5
        else:
            velocity = min(127, round(100 * np.sqrt(np.median(bloom))))
            metal[tick] = dict(hit, lane=5, velocity=velocity)
            hits.append(metal[tick])
    hits.sort(key=lambda h: (h["tick"], h["lane"]))


def sustained_crashes(hits, energy):
    """Check for a delayed broadband bloom, including strikes without a kick."""
    occupied = {h["tick"] for h in hits if h["lane"] == 5}
    items = [h for h in hits if h["lane"] in (3, 4, 6) and h["tick"] not in occupied
             and .1 <= h["start"] <= (len(energy)-60)/100]
    if not items:
        return
    bands = energy/(np.percentile(energy, 95, axis=0)+1e-7)
    for start in range(0, len(items), 256):
        block = items[start:start+256]
        indices = np.rint([h["start"]*100 for h in block]).astype(int)

        def span(a, b):
            return bands[indices[:, None]+np.arange(a, b)]

        base = span(-9, -2).mean(1)
        peak = span(-1, 5).max(1)
        body = span(6, 13).mean(1)
        # Check that the wash continues through the valleys between later
        # attacks. A short hat opening can ring for the first 200 ms too.
        tail = span(20, 32).min(1)
        late = np.percentile(span(30, 60), 10, axis=1)
        ringing = ((np.median(body, axis=1) > .3)
                   & (np.median(body/(peak+.01), axis=1) > .65)
                   & (np.median(body/(base+.01), axis=1) > 2)
                   & (np.median(tail/(body+.01), axis=1) > .45)
                   & (np.median(late/(body+.01), axis=1) > .35))
        for j in np.flatnonzero(ringing):
            hit = block[j]
            if hit["tick"] not in occupied:
                hit["lane"] = 5
                occupied.add(hit["tick"])


def reject_wire_ringing(hits, energy):
    """Compare suspected open hats with snare decays without an open hat."""
    hats = [h for h in hits if h["lane"] == 4]
    if len(hats) < 3:
        return
    snares = [h for h in hits if h["lane"] in (1, 2) and .05 < h["start"] < len(energy)/100-.18]
    if len(snares) < 8:
        return
    ticks = {h["tick"] for h in hats}
    bare = np.array([h["tick"] not in ticks for h in snares])
    if bare.sum() < 4 or (~bare).sum() < .75*len(hats):
        return
    indices = np.rint([h["start"]*100 for h in snares]).astype(int)
    contact = energy[indices[:, None]+np.arange(-2, 5)].max(1)
    level = np.linalg.norm(contact[:, :2], axis=1)
    tail = energy[indices[:, None]+np.arange(5, 16)].mean(1)
    ratio = np.linalg.norm(tail[:, 3:], axis=1)/(level+1e-7)
    shape = tail/(np.linalg.norm(tail, axis=1)[:, None]+1e-7)
    center = np.median(shape[bare], axis=0)
    ring = np.median(ratio[bare])
    similarity = shape @ center/(np.linalg.norm(center)+1e-7)
    bleed = {h["tick"]: h["start"] for h, r, s in zip(snares, ratio, similarity)
             if r < 2*ring and s > .9}
    hits[:] = [h for h in hits if h["lane"] != 4 or h["tick"] not in bleed
               or abs(h["start"]-bleed[h["tick"]]) > .04]


def decay_components(level, frames):
    """Fit overlapping nonnegative envelopes to the measured cymbal band."""
    # Columns represent a short contact, a drum head, a ringing hat and a
    # slow cymbal bloom. All four compete for the same energy at each frame.
    offset = np.arange(-2, 94)
    t = np.maximum(0, offset)
    kernels = np.stack([np.exp(-t/2), np.exp(-t/6), np.exp(-t/18),
                        np.exp(-t/54)*(1-.65*np.exp(-t/4))])
    kernels[:, :2] *= [.15, .5]
    kernels /= np.linalg.norm(kernels, axis=1, keepdims=True)
    # Two guard frames on the left. Ignore values outside the recording
    # during reconstruction, including the tail of the final stroke.
    positions = frames[:, None]+offset+2
    observed = np.pad(level, (2, 93))[positions] @ kernels.T
    weights = observed.copy()
    for _ in range(20):
        mix = np.bincount(positions.ravel(), (weights @ kernels).ravel(),
                          minlength=len(level)+95)
        mix[:2] = 0
        mix[len(level)+2:] = 0
        weights *= observed/(mix[positions] @ kernels.T+.04)
    return weights


def steady_rides(hits, energy):
    """A regular ride can build a wash without a new crash accent."""
    rides = [h for h in hits if h["lane"] == 6]
    if len(rides) < 3:
        return set()
    frames = np.rint([100*h["start"] for h in rides]).astype(int)
    level = np.linalg.norm(energy, axis=1)
    peaks = [level[max(0, i-2):max(0, i+13)].max(initial=0.) for i in frames]
    protected = set()
    for i in range(1, len(rides)-1):
        left, right = frames[i]-frames[i-1], frames[i+1]-frames[i]
        if (0 < min(left, right) and max(left, right) <= 60
                and abs(left-right) < .15*max(left, right)
                and peaks[i] < 1.5*min(peaks[i-1], peaks[i+1])):
            protected.add(rides[i]["tick"])
    return protected


def resolve_wash(hits, energy):
    """Separate long washes from pedal cuts even with other hits in between."""
    from itertools import groupby
    from scipy.ndimage import uniform_filter1d

    if not hits or len(energy) < 60:
        return
    groups = [list(row) for _, row in groupby(hits, key=lambda h: h["tick"])]
    times = [np.median([h["start"] for h in group]) for group in groups]
    frames = np.rint(np.asarray(times)*100).astype(int).clip(0, len(energy)-1)
    scale = np.percentile(energy, 95, axis=0)
    level = np.median(energy/(scale+1e-6), axis=1)
    weights = decay_components(uniform_filter1d(level, 3), frames)
    padded = np.pad(energy, ((10, 60), (0, 0)))

    def span(a, b):
        return padded[frames[:, None]+np.arange(a+10, b+10)]

    peak = span(-2, 6).max(1)
    body = span(5, 13).mean(1)
    tail = span(14, 24).mean(1)
    late = span(30, 55).min(1)
    before = span(-10, -2).mean(1)
    tilt = np.linalg.norm(body[:, :2], axis=1)/(np.linalg.norm(body[:, 3:], axis=1)+1e-6)
    bloom = np.median(body/(peak+1e-4), axis=1)
    sustain = np.median(tail/(body+1e-4), axis=1)
    wash = np.median(late/(body+1e-4), axis=1)
    rise = np.median(body/(before+1e-4), axis=1)
    protected = steady_rides(hits, energy)
    for i, group in enumerate(groups):
        metal = [h for h in group if 3 <= h["lane"] <= 6]
        if len(metal) > 1:
            continue
        stick, head, hat, ring = weights[i]
        crash = (ring > .6 and ring > hat and stick+head < .2*ring and
                 sustain[i] > .7 and tilt[i] > 1 and bloom[i] > .55 and rise[i] > 1.5)
        if not metal:
            # Recover a masked crash only on a measured drum attack.
            drum = next((h for h in group if h["lane"] <= 2), None)
            if drum and crash and ring > 1:
                hits.append(dict(drum, lane=5, velocity=min(127, round(80*np.sqrt(ring)))))
            continue
        hit = metal[0]
        lane = hit["lane"]
        if crash and (lane != 4 or wash[i] > .25) and hit["tick"] not in protected:
            hit["lane"] = 5
        elif lane == 5 and head > .4 and hat > ring and stick < .15 and tilt[i] < 1.5:
            hit["lane"] = 4
        elif (lane in (3, 6) and tilt[i] < 1 and hat > .5 and head < hat
              and bloom[i] > .3 and sustain[i] > .5 and rise[i] > 2):
            hit["lane"] = 4
        elif lane == 4 and sustain[i] < .3 and hat < head:
            hit["lane"] = 3
    hits.sort(key=lambda h: (h["tick"], h["lane"]))


def repeated_cymbals(hits, audio, energy, grid):
    """Match a sampled cymbal only when both contact and ringing agree."""
    from collections import Counter
    from scipy.signal import find_peaks

    # A sampled kit may replay the same waveform underneath a different
    # kick. Reject tonal matches and templates dominated by another drum.
    if len(audio) < 2080:
        return

    def clear(at, lane):
        i = round(at*100)
        if i < 5 or i+13 > len(energy):
            return False
        top = np.linalg.norm(energy[i-5:i+13, 3:], axis=1)
        peak = top[5:11].max()
        if peak < 1e-5 or peak < 1.5*top[:5].mean():
            return False
        tail = energy[i+6:i+13]
        bright = np.linalg.norm(tail[:, 3:])/(np.linalg.norm(tail[:, :2])+1e-4)
        sustain = top[11:].mean()/peak
        return (bright >= .8 and sustain >= .25 if lane == 4 else
                bright <= 1.25 and sustain >= .65)

    other = np.r_[-np.inf, sorted(h["start"] for h in hits if h["lane"] not in (0, 4, 5)), np.inf]
    y = np.diff(audio, n=2)
    size, contact, width = 32768, 800, 1280
    refs = []
    for h in hits:
        at, lane = h["start"], h["lane"]
        if lane not in (4, 5) or not clear(at, lane):
            continue
        ix = other.searchsorted(at)
        if min(at-other[ix-1], other[ix]-at) < .05:
            continue
        i = round(at*16000)
        ring = y[i+contact:i+contact+width]
        level = np.linalg.norm(ring)
        if len(ring) == width and level > 1e-6:
            refs.append((h, i, ring/level))
    if not refs:
        return
    refs = refs[::max(1, (len(refs)+23)//24)]
    kernels = np.fft.rfft(np.stack([v for _, _, v in refs]), size).conj()
    matches = []
    for start in range(0, len(y)-width+1, size-width+1):
        block = y[start:start+size]
        integral = np.r_[0., np.cumsum(block**2, dtype=float)]
        power = np.sqrt(integral[width:]-integral[:-width])
        scores = np.fft.irfft(np.fft.rfft(block, size)*kernels)[:, :len(power)]
        # Local maxima suppress neighbouring correlations on periodic tails.
        for row, (source, i, _) in zip(scores, refs):
            similarity = np.divide(row, power, out=np.zeros_like(row), where=power > 1e-5)
            good = np.flatnonzero((similarity > .55) & (similarity <= 1.001))
            if len(good) > 32:
                good, _ = find_peaks(similarity, height=(.55, 1.001), distance=80)
            for j in good:
                pos = start+j-contact
                if pos < 0 or abs(pos-i) <= 960:
                    continue
                score = float(similarity[j])
                lo, hi = max(0, j-80), j+81
                if np.any(row[lo:hi] > score*power[lo:hi]+1e-6):
                    continue
                a, b = y[pos:pos+contact], y[i:i+contact]
                if a @ b <= .3*np.linalg.norm(a)*np.linalg.norm(b):
                    continue
                at = pos/16000
                if clear(at, source["lane"]):
                    matches.append((score, at, source["lane"]))
    if not matches:
        return
    metal = [h for h in hits if 3 <= h["lane"] <= 6]
    occupied = Counter(h["tick"] for h in metal)
    times = np.array([h["start"] for h in metal])
    accepted = set()
    added = []
    for score, at, lane in sorted(matches, reverse=True):
        frame = round(at*100)
        if frame in accepted:
            continue
        near = np.flatnonzero(abs(times-at) < .05)
        if len(near) == 1:
            if occupied[metal[near[0]]["tick"]] > 1:
                continue
            metal[near[0]]["lane"] = lane
        elif not len(near):
            added.append((at, lane, score))
        accepted.update(range(frame-5, frame+6))
    if added:
        hits.extend(h for h in align_drums(sorted(added), grid) if h["tick"] not in occupied)
    hits.sort(key=lambda h: (h["tick"], h["lane"]))


def cymbal_band_decay(hits, energy):
    """Resolve competing cymbals by comparing their individual band decays."""
    from itertools import groupby
    from scipy.ndimage import uniform_filter1d

    if not hits or len(energy) < 60:
        return
    groups = [list(row) for _, row in groupby(hits, key=lambda h: h["tick"])]
    times = [np.median([h["start"] for h in group]) for group in groups]
    frames = np.rint(np.asarray(times)*100).astype(int).clip(0, len(energy)-1)
    # Estimate each envelope before combining bands. A short bright attack
    # can otherwise hide a long lower-frequency wash on the same stroke.
    scale = np.percentile(energy, 95, axis=0)
    bands = uniform_filter1d(energy/(scale+1e-6), 3, axis=0)

    def components(region):
        return np.mean([decay_components(col, frames) for col in region.T], axis=0)

    lower = components(bands[:, :2])  # 2.5 to 6.5 kHz
    upper = components(bands[:, 4:])  # 10.5 to 16.5 kHz
    level = np.linalg.norm(energy[:, :2], axis=1)
    rides = np.r_[-np.inf, sorted(h["start"] for h in hits if h["lane"] == 6), np.inf]
    for group, i, low, high in zip(groups, frames, lower, upper):
        metal = [h for h in group if 3 <= h["lane"] <= 6]
        if len(metal) > 1:
            continue
        stick, head, hat, ring = low
        click, short, hiss, tail = high
        # Require a ringing component on both sides of the spectrum. A
        # later crescendo may belong to the next stroke, not this one.
        crash = (ring > 1 and ring > 2*(stick+head+hat) and ring > 2*tail
                 and tail > click+short and i+33 <= len(level)
                 and level[i+15:i+33].min() <= level[i+5:i+16].mean())
        if not metal:
            if crash:
                velocity = min(127, round(80*np.sqrt(ring)))
                hits.append(dict(group[0], lane=5, velocity=velocity))
            continue
        hit = metal[0]
        lane = hit["lane"]
        if crash:
            hit["lane"] = 5
        elif lane == 5 and hiss > max(1, hat, click+short, ring) and short > .2 and hiss >= tail:
            hit["lane"] = 4
        elif (lane == 5 and stick+click > .25 and head+short > .5
              and ring < 2*(stick+head+hat) and tail > hiss and ring > hat):
            hit["lane"] = 6
        elif lane == 4 and hiss < .6 and click > .15 and ring > hat:
            # A weak tail alone is insufficient evidence for a new ride.
            at = hit["start"]
            j = rides.searchsorted(at)
            if min(at-rides[j-1], rides[j]-at) < 1:
                hit["lane"] = 6
        elif lane == 6 and hiss > max(hat, .7, short) and tail > ring and click < .15:
            hit["lane"] = 4
    hits.sort(key=lambda h: (h["tick"], h["lane"]))


def compare_cymbal_contacts(hits, power):
    """Compare contact and ringing against other strikes on this kit."""
    from collections import Counter

    if len(power) < 20:
        return
    occupied = Counter(h["tick"] for h in hits if 3 <= h["lane"] <= 6)
    notes = [h for h in hits if 3 <= h["lane"] <= 6 and occupied[h["tick"]] == 1]
    if len(notes) < 10:
        return
    lanes = np.array([n["lane"] for n in notes])
    times = np.array([n["start"] for n in notes])
    frames = np.rint(times * 100).astype(int).clip(0, len(power)-1)

    def spectrum(offset):
        # Four existing 10 ms spectra per window. Missing frames are silent.
        indices = frames[:, None] + offset + np.arange(4)
        valid = (indices >= 0) & (indices < len(power))
        values = power[indices.clip(0, len(power)-1)]
        values[~valid] = 0
        return np.sqrt(values.sum(1))

    def unit(v):
        return v / np.maximum(1e-6, np.linalg.norm(v, axis=1, keepdims=True))

    floor = spectrum(-8)
    body = np.hstack([np.maximum(0, spectrum(i) - .6*floor) for i in (-1, 3, 7)])
    shapes = unit(body)
    tails = unit(body[:, power.shape[1]:])
    # Cap the reference set and score in blocks to avoid quadratic memory.
    # Freeze all labels until voting is finished to prevent cascades.
    refs = np.linspace(0, len(notes)-1, min(512, len(notes)), dtype=int)
    bank = shapes[refs].T
    for start in range(0, len(notes), 128):
        batch = slice(start, start+128)
        scores = shapes[batch] @ bank
        scores[abs(times[batch, None]-times[refs]) < .12] = 0
        nearest = np.argpartition(-scores, 3, axis=1)[:, :3]
        for i, (row, peers) in enumerate(zip(scores, nearest), start):
            group = refs[peers]
            lane = lanes[group[0]]
            if lane == lanes[i] or not np.all(lanes[group] == lane):
                continue
            # A loud snare can dominate the initial spectrum. Also require
            # the three peers to agree after the contact has passed.
            if row[peers].min() >= .85 and (tails[group] @ tails[i]).min() >= .75:
                notes[i]["lane"] = int(lane)


def _contact_spectra(times, power, windows):
    """Remove the preceding wash in power before comparing amplitudes."""
    frames = np.rint(times*100).astype(int)

    def band(a, b):
        ix = (frames[:, None] + np.arange(a, b)).clip(0, len(power)-1)
        return power[ix].mean(1)

    prior = band(-7, -2)
    return [np.sqrt(np.maximum(0, band(a, b)-prior)) for a, b in windows]


def _unit_profiles(x):
    return x / np.maximum(1e-8, np.linalg.norm(x, axis=1, keepdims=True))


def recover_layered_snares(hits, audio):
    """Find a snare hidden by a kick or cymbal using this kit's head and wire noise."""
    from itertools import groupby

    if len(hits) < 20 or len(audio) < 1600:
        return
    groups = [list(row) for _, row in groupby(hits, key=lambda h: h["tick"])]
    if len(groups) < 20:
        return
    lanes = np.zeros((len(groups), 10), dtype=bool)
    for i, row in enumerate(groups):
        for note in row:
            lanes[i, note["lane"]] = True
    kick = lanes[:, 0]
    snare = lanes[:, 1] | lanes[:, 2]
    tom = lanes[:, 7:].any(1)
    refs = snare & ~kick & ~tom
    if refs.sum() < 6:
        return
    times = np.array([min(n["start"] for n in row) for row in groups])
    frames = np.rint(times*16000).astype(int)
    window = np.hanning(640).astype("f")
    # Remove the previous wash before comparing 150–550 Hz and
    # 600–2475 Hz independently. Bound memory on long recordings.
    signal = np.empty((len(groups), 100), dtype="f")
    for start in range(0, len(groups), 128):
        ix = frames[start:start+128, None]+np.arange(640)

        def spectrum(offset):
            data = audio[(ix+offset).clip(0, len(audio)-1)]
            return abs(np.fft.rfft(data*window))[:, :100]

        signal[start:start+len(ix)] = np.maximum(0, (spectrum(-80)+spectrum(240))*.5-spectrum(-720))

    def compare(part):
        profile = _unit_profiles(part)
        center = _unit_profiles(np.median(profile[refs], axis=0, keepdims=True))[0]
        power = np.linalg.norm(part, axis=1)
        return profile @ center, power/max(1e-8, np.median(power[refs]))

    body, head = compare(signal[:, 6:23])
    wire, buzz = compare(signal[:, 24:100])
    existing = np.r_[-np.inf, sorted(n["start"] for n in hits if n["lane"] in (1, 2)), np.inf]
    pos = existing.searchsorted(times)
    away = np.minimum(times-existing[pos-1], existing[pos]-times) > .065
    candidates = (~snare & ~tom & away & (body > .85) & (wire > .72)
                  & (head > .15) & (buzz > .12) & (kick | ((buzz > .2) & (body > .9))))
    # Compare against strokes on the masking instrument. A kit's usual
    # kick click or cymbal transient must not become another drum.
    for other in (kick & ~snare, lanes[:, 3:7].any(1) & ~snare & ~kick):
        if other.sum() >= 5:
            candidates &= ~other | ((body > np.median(body[other])+.12)
                                    & (head > 1.5*np.median(head[other])))
    reference = np.median([n["velocity"] for i in np.flatnonzero(refs)
                           for n in groups[i] if n["lane"] in (1, 2)])
    last = -np.inf
    for i in np.flatnonzero(candidates):
        if times[i]-last <= .065:
            continue
        last = times[i]
        velocity = int(np.clip(round(reference*np.sqrt(min(head[i], buzz[i]))), 1, 127))
        hits.append(dict(tick=groups[i][0]["tick"], ticks=groups[i][0]["ticks"], start=float(last), lane=2 if velocity < 60 else 1,
                         velocity=velocity))
    if last > -np.inf:
        hits.sort(key=lambda n: (n["tick"], n["lane"]))


def resolve_soft_snares(hits, power):
    """Compare isolated hat-like attacks with exposed snares in this recording."""
    if len(hits) < 25 or len(power) < 20:
        return
    notes = sorted(hits, key=lambda h: h["start"])
    times = np.array([h["start"] for h in notes])
    gaps = np.diff(np.r_[-np.inf, times, np.inf])
    # A simultaneous kick or cymbal can dominate either spectral profile.
    solo = np.minimum(gaps[:-1], gaps[1:]) > .05
    lanes = np.array([h["lane"] for h in notes])
    snares = solo & ((lanes == 1) | (lanes == 2))
    hats = solo & (lanes == 3)
    if snares.sum() < 8 or hats.sum() < 8:
        return
    attack, body = _contact_spectra(times, power, [(-1, 4), (4, 9)])
    # Power starts at 3 kHz in 100 Hz bins. The upper quartile above
    # 8.5 kHz gives a hat reference even when soft snares outnumber hats.
    brightness = np.linalg.norm(_unit_profiles(attack)[:, 55:], axis=1)
    low = np.median(brightness[snares])
    high = np.percentile(brightness[hats], 75)
    if high-low < .15:
        return
    clear = hats & (brightness >= high)
    # A loud cymbal accent can resemble the snare in the upper bands.
    # Only infer soft strokes where exposed hats are strong enough to
    # distinguish their attacks from the wire noise of the drum.
    strength = np.linalg.norm(attack, axis=1)
    hat_level = np.median(strength[clear])
    if hat_level < np.median(strength[snares]):
        return
    shapes = _unit_profiles(np.hstack([attack, body]))
    bank = _unit_profiles(np.array([np.median(shapes[mask], axis=0) for mask in (snares, clear)]))
    snare, hat = (shapes @ bank.T).T
    occupied = {h["tick"] for h in hits if h["lane"] in (1, 2)}
    soft = hats & (snare > hat+.05) & (snare > .75) & (brightness < (low+high)/2)
    soft &= strength <= hat_level
    for i in np.flatnonzero(soft):
        note = notes[i]
        if note["tick"] not in occupied:
            note["lane"] = 2
            occupied.add(note["tick"])
    if soft.any():
        hits.sort(key=lambda h: (h["tick"], h["lane"]))


def resolve_ride_contacts(hits, power):
    """Separate a ringing ride from short hats and simultaneous drum hits."""
    if len(power) < 20 or sum(h["lane"] == 6 for h in hits) < 10:
        return
    # Use only contacts already heard. Keep simultaneous notes together,
    # and never move the original strike or use a grid pulse as evidence.
    groups = []
    for hit in sorted(hits, key=lambda h: h["start"]):
        if not groups or hit["start"]-groups[-1][-1]["start"] > .035:
            groups.append([])
        groups[-1].append(hit)
    times = np.array([group[0]["start"] for group in groups])
    occupied = {(h["tick"], h["lane"]) for h in hits}
    present = np.zeros((len(groups), 10), bool)
    for i, group in enumerate(groups):
        for h in group:
            present[i, 1 if h["lane"] == 2 else h["lane"]] = True
    solo = present.sum(1) == 1
    labels = [k for k in (0, 1, 3, 4, 5, 6) if (solo & present[:, k]).sum() >= 6]
    if 6 not in labels or len(labels) < 2:
        return

    envelope = np.hstack(_contact_spectra(times, power, [(-1, 3), (3, 7), (7, 11)]))
    shapes = _unit_profiles(envelope)
    tail = np.linalg.norm(shapes[:, 2*power.shape[1]:], axis=1)
    bank = _unit_profiles(np.array([np.median(shapes[solo & present[:, k]], axis=0) for k in labels]))
    scores = shapes @ bank.T
    ride = scores[:, labels.index(6)]
    other = scores[:, :-1].max(1)  # Ride is last in labels.
    sustain = np.linalg.norm(envelope[:, power.shape[1]:], axis=1)
    reference = np.median(sustain[solo & present[:, 6]])
    ringing = np.median(tail[solo & present[:, 6]]) >= .25
    rides = times[present[:, 6]]
    pos = rides.searchsorted(times)
    edges = np.r_[-np.inf, rides, np.inf]
    span = edges[pos+1] - edges[pos]
    for i, group in enumerate(groups):
        metals = [h for h in group if h["lane"] >= 3]
        if len(metals) > 1 or group[-1]["start"]-times[i] > .035:
            continue
        if present[i, 6] and 3 in labels and tail[i] <= .16:
            hat = scores[i, labels.index(3)]
            key = metals[0]["tick"], 3
            if key not in occupied and hat > .8 and hat > ride[i]+.04 and hat >= other[i]:
                occupied.add(key)
                metals[0]["lane"] = 3
        elif ringing and tail[i] > .2 and ride[i] > other[i]+.04:
            target = metals[0] if metals else group[0]
            if (target["tick"], 6) in occupied:
                continue
            if present[i, 3] and span[i] <= 2 and ride[i] > .78:
                metals[0]["lane"] = 6
                occupied.add((target["tick"], 6))
            elif not metals and span[i] <= 1.5 and ride[i] > .8:
                relative = sustain[i] / max(1e-8, reference)
                velocity = min(127, max(1, round(80*np.sqrt(relative))))
                hits.append(dict(target, lane=6, velocity=velocity))
                occupied.add((target["tick"], 6))
    hits.sort(key=lambda h: (h["tick"], h["lane"]))


def percussion(raw, *, include_decay=False):
    if not np.any(raw):
        return [], None, None, np.empty(0, dtype="f")
    spatial = []
    channels = None
    if raw.ndim == 2:
        if raw.shape[1] == 2:
            if include_decay and len(raw)//441 >= 30:
                channels = np.empty((len(raw)//441, 2), dtype="f")
            spatial = stereo_cymbals(raw, channels=channels)
        raw = raw.mean(axis=1)
    audio = resample_poly(raw, 160, 441)
    bands = envelopes(audio)
    frames = raw[: len(raw) // 441 * 441].reshape(-1, 441)
    window = np.hanning(441).astype("f")
    energy = np.empty(len(frames), dtype="f")
    decay = np.empty((len(frames), 7), dtype="f") if include_decay else None
    detail = np.empty((len(frames), 130), dtype="f") if include_decay else None
    for i in range(0, len(frames), 512):
        block = frames[i:i+512]
        spectrum = np.fft.rfft(block * window, axis=1)
        energy[i:i+len(block)] = np.linalg.norm(spectrum[:, 86:165], axis=1)
        if include_decay:
            power = abs(spectrum[:, :165])**2
            detail[i:i+len(block)] = power[:, 30:160]
            decay[i:i+len(block)] = np.sqrt(np.add.reduceat(power, np.arange(25, 165, 20), axis=1))
    high = None
    if len(energy) >= 30:
        level = np.convolve(energy, [0.25, 0.5, 0.25], mode="same")
        ref = np.percentile(level, 99.5)
        if ref > 0.04:
            high = level / ref
    result = detect(audio, bands), high, bands, audio
    if include_decay:
        return *result, spatial, decay, detail, channels
    return (*result, spatial) if spatial else result


def separate_singing(events, lead, vocal_support):
    """Avoid writing a recovered guitar phrase again as singing."""
    if len(lead) < 3 or vocal_support is None or not len(vocal_support):
        return events
    # Only notes found in the vocal stem, confirmed on the guitar bus
    # and actually placed on the fretboard can claim a vocal attack.
    lead = sorted(lead)
    keep = np.ones(len(events), bool)
    held = np.zeros(len(events), bool)
    centers = (np.arange(len(vocal_support)) + 1) * 0.48
    for i, note in enumerate(events):
        start, stop, pitch = note["start"], note["end"], note["midi"]
        near = vocal_support[
            abs(centers - (start + stop) / 2) <= max(0.48, (stop - start) / 2)
        ]
        if not len(near) or near.max() >= 0.5:
            continue
        for a, b, key in lead:
            if abs(pitch - key) not in (0, 12):
                continue
            overlap = min(b, stop) - max(a, start)
            if overlap >= 0.8 * (stop - start):
                held[i] = True
            if overlap < 0.5 * min(b - a, stop - start) or abs(a - start) > 0.08:
                continue
            keep[i] = False
            break
    # One simultaneous unison is common. Require several distinct pitches
    # with matching attacks in the same continuous passage.
    matches = np.flatnonzero(~keep)
    keep[:] = True
    first = 0
    for j in range(1, len(matches) + 1):
        if (
            j < len(matches)
            and events[matches[j]]["start"] - events[matches[j - 1]]["end"] < 2
        ):
            continue
        group = matches[first:j]
        first = j
        if len(group) >= 3 and len({events[k]["midi"] % 12 for k in group}) >= 2:
            keep[group] = False
            # Subdivisions of the same sustained pitch between verified
            # attacks must not reappear as isolated syllables.
            inside = slice(group[0], group[-1] + 1)
            keep[inside] &= ~held[inside]
    return [n for n, retain in zip(events, keep, strict=True) if retain]


def refine_slow_strokes(hits, grid):
    """Use finer notation only for audible errors left by the normal grid."""
    from itertools import groupby

    if not hits:
        return
    bars = grid["bars"]
    unit = grid["pulseTicks"]
    beats = np.r_[np.concatenate([b["beats"][:-1] for b in bars]), bars[-1]["beats"][-1]]
    axis = np.arange(len(beats)) * unit
    groups = [(tick, list(row)) for tick, row in groupby(hits, key=lambda h: h["tick"])]
    previous = -unit
    for i, (tick, group) in enumerate(groups):
        written = np.interp(tick, axis, beats)
        if max(abs(h["start"] - written) for h in group) > .05:
            following = groups[i+1][0] if i+1 < len(groups) else axis[-1]
            starts = np.array([h["start"] for h in group])
            raw = np.interp(np.median(starts), beats, axis)
            # Stay within this pulse and keep both adjacent durations writable.
            step = PPQ // 16 if tick % (PPQ // 16) == 0 else PPQ // 24
            target = round(raw / step) * step
            if previous + 20 <= target <= following - 20 and tick // unit == target // unit:
                moved = np.interp(target, axis, beats)
                if np.all(abs(starts - moved) + .012 < abs(starts - written)):
                    for hit in group:
                        hit["tick"] = target
                    tick = target
        previous = tick
    durations(hits, unit, int(axis[-1]))


def _fading_hats(metals, times, top):
    """A weak tail between regular hits is suspect only if its phase is rare."""
    discard = set()
    offsets = np.arange(-5, 7)
    for j in range(2, len(times)-2):
        if metals[j]["lane"] != 3:
            continue
        left, at, right = times[j-1:j+2]
        period = right-left
        if not .14 < period < .75 or min(at-left, right-at) < .2*period:
            continue
        i = round(at*100)
        if i < 8 or i+6 >= len(top):
            continue
        peak = top[i-1:i+5].max()
        if peak >= .7*top[i-7:i-2].mean():
            continue
        targets = left+period*offsets
        tolerance = min(.18*period, .06)
        ix = _nearest_contacts(times, targets)
        regular = abs(times[ix]-targets) < tolerance
        if regular.sum() < 8 or min(regular[:6].sum(), regular[6:].sum()) < 3:
            continue
        shifted = targets+(at-left)
        extra = abs(times[_nearest_contacts(times, shifted)]-shifted) < tolerance
        if extra.sum() > 2:
            continue
        frames = np.rint(times[ix[regular]]*100).astype(int)
        levels = top[(frames[:, None]+np.arange(-1, 5)).clip(0, len(top)-1)].max(1)
        if peak < .6*np.median(levels):
            discard.add(id(metals[j]))
    return discard


def _nearest_contacts(times, target):
    right = times.searchsorted(target).clip(1, len(times)-1)
    return right - (target-times[right-1] <= times[right]-target)


def _phrase_neighbors(times, centers, steps):
    """Vote on both sides of the gap and account for small tempo changes."""
    shifts = np.r_[-8:0, 1:9]
    same_phase = shifts % 2 == 0

    def nearby(period, tolerance):
        target = centers[:, None] + period[:, None]*shifts
        nearest = _nearest_contacts(times, target)
        return nearest, abs(times[nearest]-target) < tolerance[:, None]

    indices, near = nearby(steps, np.minimum(.065, .22*steps))
    valid = near & same_phase
    # Median of the measured intervals from the missing position.
    slopes = np.where(valid, (times[indices]-centers[:, None])/shifts, np.inf)
    slopes.sort(axis=1)
    n = valid.sum(1)
    rows = np.arange(len(n))
    refined = (slopes[rows, n//2]+slopes[rows, (n-1)//2])*.5
    indices, near = nearby(np.where(n, refined, steps), np.minimum(.07, .25*steps))
    phase = near & same_phase
    # A sequence of quarters alone cannot justify inserting eighths.
    eligible = ((n > 0) & (near.sum(1) >= 7) & (near[:, :8].sum(1) >= 2)
                & (near[:, 8:].sum(1) >= 2) & (phase.sum(1) >= 3)
                & phase[:, :8].any(1) & phase[:, 8:].any(1))
    for i in np.flatnonzero(eligible):
        yield i, indices[i, near[i]]


def _bar_contacts(times, peaks, beats, axis, bars, lanes):
    """Compare real attacks at matching phases across adjacent bars."""
    lengths = np.array([b["ticks"] for b in bars])
    if len(lengths) < 5:
        return
    at = peaks*.01
    pos = times.searchsorted(at)
    inside = (pos >= 2) & (pos <= len(times)-2)
    pos = pos[inside]
    at = at[inside]
    room = np.minimum(at-times[pos-1], times[pos]-at)
    keep = (room >= .085) & (times[pos]-times[pos-1] < 1.5)
    at = at[keep]
    pos = pos[keep]
    if not len(at):
        return
    frames = peaks[inside][keep]
    ticks = np.interp(at, beats, axis)
    starts = np.array([b["tick"] for b in bars])
    bar = (starts.searchsorted(ticks, side="right")-1).clip(0, len(bars)-1)
    adjacent = bar[:, None] + np.r_[-4:0, 1:5]
    other = adjacent.clip(0, len(bars)-1)
    valid = (adjacent == other) & (lengths[other] == lengths[bar, None])
    offsets = starts[other]-starts[bar, None]
    target = np.interp(ticks[:, None]+offsets, axis, beats)
    ix = _nearest_contacts(times, target)
    match = valid & (abs(times[ix]-target) < np.minimum(.045, .25*room[keep, None]))
    enough = (match.sum(1) >= 4) & match[:, :4].any(1) & match[:, 4:].any(1)
    # A change of groove can preserve a single accent at the same phase.
    for side in (-1, 0):
        anchor = times[pos+side]
        around = np.interp(np.interp(anchor, beats, axis)[:, None]+offsets, axis, beats)
        confirms = abs(times[_nearest_contacts(times, around)]-around) < .055
        enough &= (match & confirms).sum(1) >= 3
    for k in np.flatnonzero(enough):
        group = ix[k, match[k]]
        left = pos[k]-1
        if lanes[left] == lanes[left+1] and (lanes[group] == lanes[left]).mean() >= .65:
            yield frames[k], np.r_[group, left, left+1]


def review_phrase_cymbals(hits, energy, grid):
    """Use nearby repetitions to locate quiet, independently audible contacts."""
    from collections import Counter

    notes = sorted(hits, key=lambda h: h["start"])
    metals = [h for h in notes if 3 <= h["lane"] <= 6]
    if len(metals) < 7 or energy is None or len(energy) < 40:
        return
    times = np.array([h["start"] for h in metals])
    steps = np.diff(times)*.5
    gaps = np.flatnonzero((steps > .085) & (steps < .6))
    centers = times[gaps]+steps[gaps]
    top = np.linalg.norm(energy[:, 3:], axis=1)
    floor = np.convolve(np.pad(top, (7, 0)), np.ones(4)/4, "valid")[:len(top)]
    flux = top-floor
    peaks = np.flatnonzero((flux > 0) & (flux > np.roll(flux, 1)) & (flux >= np.roll(flux, -1)))
    peaks = peaks[(peaks >= 8) & (peaks+9 < len(top))]
    if not len(peaks):
        return
    unit = grid["pulseTicks"]
    bars = grid["bars"]
    beats = np.array([t for bar in bars for t in bar["beats"][:-1]] + [bars[-1]["beats"][-1]])
    axis = np.arange(len(beats))*unit
    occupied = {h["tick"] for h in metals}
    written = np.array(sorted({h["tick"] for h in hits}))
    end = bars[-1]["tick"]+bars[-1]["ticks"]
    starts = np.array([n["start"] for n in notes])
    additions = []
    candidates = []
    for j, group in _phrase_neighbors(times, centers, steps[gaps]):
        radius = min(.06, .24*steps[gaps[j]])
        lo, hi = peaks.searchsorted([(centers[j]-radius)*100, (centers[j]+radius)*100])
        if lo == hi:
            continue
        i = peaks[lo+flux[peaks[lo:hi]].argmax()]
        candidates.append((i, group))
    lanes = np.array([m["lane"] for m in metals])
    # Keep both hypotheses. An even subdivision can have the wrong timbre
    # while the same position in adjacent bars agrees with the attack.
    candidates.extend(_bar_contacts(times, peaks, beats, axis, bars, lanes))
    for i, group in sorted(candidates, key=lambda item: item[0]):
        lane, votes = Counter(metals[q]["lane"] for q in group).most_common(1)[0]
        if lane == 5 or votes < .65*len(group):
            continue
        # A brief beater click and a swell in the previous cymbal's
        # decay are not independent metal contacts.
        if flux[i] < .4*top[i] or top[i+4:i+9].max() < .08*top[i]:
            continue
        refs = [metals[q] for q in group if metals[q]["lane"] == lane]
        frames = np.rint([h["start"]*100 for h in refs] + [i]).astype(int)
        # Check the spectral rise against neighbours of the same instrument.
        contact = energy[(frames[:, None]+np.arange(-1, 4)).clip(0, len(top)-1)].max(1)
        prior = energy[(frames[:, None]+np.arange(-7, -3)).clip(0, len(top)-1)].mean(1)
        rise = np.maximum(0, contact-prior)
        strength = np.linalg.norm(rise[:, 3:], axis=1)
        level = strength[-1]/max(1e-8, np.median(strength[:-1]))
        shapes = _unit_profiles(rise)
        bright = np.linalg.norm(shapes[:, 3:], axis=1)
        if (level < .12 or np.median(shapes[:-1] @ shapes[-1]) < .85
                or np.median(bright[:-1]) < .55 or bright[-1] < .5):
            continue
        at = i*.01
        if additions and at-additions[-1]['start'] < .085:
            continue
        pos = int(starts.searchsorted(at))
        near = min(notes[max(0, pos-1):pos+1], key=lambda h: abs(h["start"]-at))
        distance = abs(near["start"]-at)
        if .025 < distance < .065 and near["lane"] < 3:
            continue
        if distance <= .025:
            tick = near["tick"]
        else:
            raw = np.interp(at, beats, axis)
            # Keep existing notes fixed and leave writable durations.
            for quantum in (120, 80, 60, 40, 30, 20):
                tick = round(raw/quantum)*quantum
                jx = int(written.searchsorted(tick))
                prev = written[jx-1] if jx else -20
                nxt = written[jx] if jx < len(written) else end
                if (prev+20 <= tick <= nxt-20 and tick % unit <= unit-20
                        and abs(np.interp(tick, axis, beats)-at) < .035):
                    break
            else:
                continue
        if tick in occupied or tick >= end or (additions and tick < additions[-1]["tick"]+20):
            continue
        occupied.add(tick)
        velocity = round(np.median([n["velocity"] for n in refs])*np.sqrt(level))
        additions.append(dict(tick=tick, lane=lane, start=at, velocity=min(127, max(1, velocity))))
    discard = _fading_hats(metals, times, top)
    if additions or discard:
        hits[:] = [h for h in hits if id(h) not in discard]
        hits.extend(additions)
        hits.sort(key=lambda h: (h["tick"], h["lane"]))
        durations(hits, unit, end)


def reject_matching_drum_tails(hits, power):
    """Check an overlapping hat against isolated hits of the same drum."""
    if power is None or len(power) < 20:
        return
    groups = {}
    for note in hits:
        groups.setdefault(note["tick"], []).append(note)
    discard = set()
    for lane in (1, 2, 7, 8, 9):
        refs = [row[0] for row in groups.values() if len(row) == 1 and row[0]["lane"] == lane]
        if len(refs) < 6:
            continue
        hats = [hat for row in groups.values() if len(row) > 1 for hat in row
                if hat["lane"] == 3 and any(d["lane"] == lane and
                    abs(d["start"]-hat["start"]) <= .025 for d in row)]
        if not hats:
            continue
        # Bound the reference bank for long songs. A weak hat may resemble
        # the drum at contact, but should leave distinct high-frequency decay.
        refs = refs[::(len(refs)+255)//256]
        times = np.array([n["start"] for n in refs+hats])
        windows = _contact_spectra(times, power, [(-1, 3), (3, 7), (7, 12), (12, 18)])
        treble = np.hstack([w[:, 60:] for w in windows])
        level = np.linalg.norm(treble, axis=1)
        count = len(refs)
        limit = 1.05*np.median(level[:count])
        if limit <= 1e-8:
            continue
        full = _unit_profiles(np.hstack(windows))
        high = _unit_profiles(treble)
        for start in range(count, len(times), 128):
            stop = start+128
            match = np.minimum(full[start:stop] @ full[:count].T, high[start:stop] @ high[:count].T)
            duplicate = ((match > .85).sum(1) >= 3) & (level[start:stop] < limit)
            discard.update(id(hats[start-count+k]) for k in np.flatnonzero(duplicate))
    if discard:
        hits[:] = [h for h in hits if id(h) not in discard]


def reject_drum_overtones(hits, energy):
    """Reject weak hat labels explained by a simultaneous snare or tom."""
    if energy is None or len(energy) < 10:
        return
    drums = {}
    metal = []
    for h in hits:
        if h["lane"] in (1, 2, 7, 8, 9):
            drums.setdefault(h["tick"], []).append(h["start"])
        elif 3 <= h["lane"] <= 6:
            metal.append(h)
    if len(metal) < 7 or not drums:
        return
    times = np.array(sorted(h["start"] for h in metal))
    frames = np.rint([h["start"]*100 for h in metal]).astype(int)
    attacks = energy[(frames[:, None]+np.arange(-1, 5)).clip(0, len(energy)-1)].max(1)
    upper = np.linalg.norm(attacks[:, 3:], axis=1)
    lower = np.linalg.norm(attacks[:, :2], axis=1)
    high_ref, low_ref = np.median(upper), np.median(lower)
    if min(high_ref, low_ref) < 1e-7:
        return
    # Require weak treble both in absolute spectral balance and relative
    # to this recording's cymbals. A kick alone is poor evidence of bleed.
    weak = ((upper < .55*lower) & (upper < .8*high_ref)
            & (upper*low_ref < .65*lower*high_ref))
    discard = set()
    for i in np.flatnonzero(weak):
        h = metal[i]
        t = h["start"]
        if h["lane"] != 3 or not any(abs(s-t) <= .025 for s in drums.get(h["tick"], ())):
            continue
        before = energy[(frames[i]+np.arange(-8, -3)).clip(0, len(energy)-1), 3:]
        if lower[i] >= low_ref and np.linalg.norm(before.mean(0)) <= .1*upper[i]:
            continue
        # Keep a quiet stroke in a regular run, ignoring simultaneous metal.
        a, b = times.searchsorted([t-.08, t+.08])
        if a >= 2 and b+2 <= len(times):
            gaps = np.diff(np.r_[times[a-2:a], t, times[b:b+2]])
            if gaps.min() > .75*gaps.max():
                continue
        discard.add(id(h))
    if discard:
        hits[:] = [h for h in hits if id(h) not in discard]


def reject_duplicate_hats(hits, energy, channels=None):
    """Remove a second label when the snare explains the hat's attack and decay."""
    from itertools import groupby

    if len(energy) < 20:
        return
    rows = []
    for _, notes in groupby(hits, key=lambda h: h["tick"]):
        group = list(notes)
        lanes = {n["lane"] for n in group}
        if max(lanes) > 4:
            continue
        starts = [n["start"] for n in group]
        spread = max(starts)-min(starts)
        if spread < .04:
            rows.append((group, round(100*sum(starts)/len(starts)), spread,
                         bool(lanes & {1, 2}), 3 in lanes, 4 in lanes))
    if len(rows) < 14:
        return
    groups, frames, spread, snare, hat, opened = zip(*rows)
    snare, hat, opened = map(np.asarray, (snare, hat, opened))
    paired = snare & hat & ~opened & (np.asarray(spread) <= .025)
    if paired.sum() < 2:
        return

    def indices(start, stop):
        return (np.asarray(frames)[:, None] + np.arange(start, stop)).clip(0, len(energy)-1)

    contact = indices(-1, 4)
    floor = np.sqrt(np.mean(energy[indices(-7, -2)]**2, axis=1))
    attack = np.maximum(0, np.sqrt(np.mean(energy[contact]**2, axis=1))-floor)
    tail = np.maximum(0, np.sqrt(np.mean(energy[indices(4, 9)]**2, axis=1))-floor)
    profile = np.hstack([attack, tail])
    level = np.linalg.norm(profile, axis=1)
    active = level > .03*np.percentile(level, 95)
    drums = snare & ~hat & ~opened & active
    hats = hat & ~snare & active
    if hats.sum() < 6 or drums.sum() < 6:
        return

    # Require separable surfaces in this kit. A dark hat or a bright
    # snare may make the upper bands ambiguous.
    treble = np.linalg.norm(attack[:, 3:], axis=1)
    bright = treble / np.maximum(np.linalg.norm(attack, axis=1), 1e-8)
    hat_level = np.median(treble[hats])
    if hat_level < 2*np.median(treble[drums]):
        return
    low, high = np.median(bright[drums]), np.percentile(bright[hats], 75)
    if high-low < .2:
        return
    shapes = _unit_profiles(profile)
    bank = _unit_profiles(np.array([np.median(shapes[m], axis=0) for m in (drums, hats)]))
    drum_score, hat_score = (shapes @ bank.T).T
    bleed = paired & (bright < (low+high)/2) & (drum_score > .85) & (drum_score > hat_score+.07)
    ringing = np.linalg.norm(tail[:, 3:], axis=1)
    weak = (treble < hat_level) & (ringing <= np.median(ringing[hats]))
    if channels is not None:
        left, right = channels[contact].sum(axis=1).T
        pan = (left-right)/np.maximum(left+right, 1e-8)
        side = np.median(pan[hats])
        if abs(side) > .25:
            # Keep hits on the hat's side. A centred, snare-like transient
            # can be bleed even when its treble is loud.
            toward = pan*np.sign(side)
            weak &= toward < .6*abs(side)
            residual = _unit_profiles(np.maximum(0, shapes-drum_score[:, None]*bank[0]))
            weak |= ((toward < .1) & (drum_score > hat_score+.25)
                     & (ringing < treble) & (residual @ bank[1] < .75))
    remove = set()
    for i in np.flatnonzero(bleed & weak):
        # Preserve the earliest measured onset, even within a shared tick.
        first = min(n["start"] for n in groups[i] if n["lane"] != 3)
        remove.update(id(n) for n in groups[i] if n["lane"] == 3 and n["start"] >= first)
    hits[:] = [n for n in hits if id(n) not in remove]


def reject_snare_bleed(hits, energy):
    """Test simultaneous hats against the snare and hat of this recording."""
    from itertools import groupby

    if energy is None or not len(energy):
        return
    rows, frames, kinds = [], [], []
    for _, row in groupby(hits, key=lambda h: h["tick"]):
        group = list(row)
        lanes = {h["lane"] for h in group} - {0}
        if not lanes or max(lanes) > 4:
            continue
        starts = [h["start"] for h in group if h["lane"]]
        if max(starts) - min(starts) > .025:
            continue
        rows.append(group)
        frames.append(round(100 * sum(starts) / len(starts)))
        kinds.append((min(lanes) <= 2, max(lanes) >= 3))
    if len(rows) < 11:
        return
    snare, hat = np.asarray(kinds).T
    solo_snare, solo_hat = snare & ~hat, hat & ~snare
    if solo_snare.sum() < 5 or solo_hat.sum() < 5 or not (snare & hat).any():
        return

    # Subtract the preceding wash, then compare attack, body and decay.
    padded = np.pad(energy, ((9, 14), (0, 0)))
    indices = np.clip(frames, 0, len(energy)-1)[:, None] + 9

    def span(a, b):
        return padded[indices + np.arange(a, b)]

    def unit(x):
        return x / np.maximum(1e-7, np.linalg.norm(x, axis=-1, keepdims=True))

    floor = span(-9, -3).mean(1)
    profile = np.stack((span(-2, 3).max(1), span(3, 7).mean(1), span(7, 14).mean(1)), 1)
    shapes = unit(np.maximum(0, profile - floor[:, None, :]).reshape(len(rows), -1))
    drum = unit(np.median(shapes[solo_snare], axis=0))
    metal = unit(np.median(shapes[solo_hat], axis=0))
    if not drum.any() or not metal.any():
        return
    # Keep the hat if it still explains the residual after snare projection.
    similarity = shapes @ drum
    residual = unit(np.maximum(0, shapes - np.outer(similarity, drum)))
    bleed = snare & hat & (similarity > .85) & (similarity > shapes @ metal + .2)
    bleed &= residual @ metal < .75
    remove = {id(h) for i in np.flatnonzero(bleed) for h in rows[i] if h["lane"] in (3, 4)}
    hits[:] = [h for h in hits if id(h) not in remove]


def arrange_band(
    analysis, drums, ctx, duration, origin, *, played_lead=(), vocal_support=None, include_toms=False
):
    attacks, high, bands, audio, *spatial = drums
    if attacks:
        origin = min(origin, attacks[0][0])
    origin, (grid, events) = align(analysis, ctx, duration, origin)
    events = separate_singing(events, played_lead, vocal_support)
    finger(events, tuning=vocal_tuning(events))
    if bands is None:
        return origin, (grid, events, [])
    hits = score_hits(attacks, grid, high, bands, audio) if attacks else []
    if hits and spatial:
        spatial_strokes(hits, spatial[0], grid)
        if len(spatial) > 1:
            crash_accents(hits, spatial[1])
            snare_decay(hits, spatial[1])
            faint_cymbals(hits, spatial[1], grid)
            cymbal_resonances(hits, audio)
            crash_resonances(hits, audio, grid)
            snare_resonances(hits, audio, bands, grid)
    if include_toms:
        from drum_score import merge_toms, tom_strokes
        merge_toms(hits, tom_strokes(audio, bands, grid), bands)
    hits = unique_hats(hits, grid, bands[-1])
    hits = refine_strokes(hits, grid)
    hits = separate_attacks(hits, grid)
    refine_slow_strokes(hits, grid)
    if len(spatial) > 1 and hits:
        sustained_crashes(hits, spatial[1])
        size = len(hits)
        reject_wire_ringing(hits, spatial[1])
        resolve_wash(hits, spatial[1])
        repeated_cymbals(hits, audio, spatial[1], grid)
        cymbal_band_decay(hits, spatial[1])
        reject_snare_bleed(hits, spatial[1])
        if len(spatial) > 2:
            compare_cymbal_contacts(hits, spatial[2])
            resolve_ride_contacts(hits, spatial[2])
            resolve_soft_snares(hits, spatial[2])
            reject_duplicate_hats(hits, spatial[1], spatial[3] if len(spatial) > 3 else None)
        if len(hits) != size:
            last = grid["bars"][-1]
            durations(hits, grid["pulseTicks"], last["tick"]+last["ticks"])
        review_phrase_cymbals(hits, spatial[1], grid)
        reject_drum_overtones(hits, spatial[1])
        if len(spatial) > 2:
            reject_matching_drum_tails(hits, spatial[2])
        recover_layered_snares(hits, audio)
    print("Ударов", len(hits))
    return origin, (grid, events, hits)


def song_drums(grid, hits):
    """Exclude ghost snares before counting bars or synchronizing the other parts."""
    hits = [h for h in hits if h.get("lane") != 2]
    if not hits:
        return []
    starts = np.array([bar["tick"] for bar in grid["bars"]])
    occupied = starts.searchsorted([h["tick"] for h in hits], side="right")
    return hits if len(np.unique(occupied)) > 8 else []


def sync_notation(axis, plans, events, hits):
    """Agree on simultaneous measured attacks without moving separate picks."""
    from collections import defaultdict
    from itertools import groupby, pairwise

    from metrical_score import DIVISIONS

    guitars = defaultdict(list)
    for plan in plans:
        for beat, (times, _, _) in plan.items():
            for index, time in enumerate(times):
                guitars[round(time, 6)].append((plan, beat, index))

    # Drum hits on one written stem must move together, including cymbals.
    strokes = [list(g) for _, g in groupby(hits, key=lambda h: h["tick"])]
    players = defaultdict(list)
    for i, note in enumerate(events):
        players[round(note["start"], 6)].append((events, i))
    for i, chord in enumerate(strokes):
        shared = {
            round(n["start"], 6) for n in chord if round(n["start"], 6) in guitars
        }
        if len(shared) == 1:
            players[shared.pop()].append((strokes, i))

    band_times = {round(n["start"], 6) for n in hits} | players.keys()

    def retime(plan, beat, index, target, *, refit=False):
        times, points, (count, slots) = plan[beat]
        ticks = [s * (PPQ // count) for s in slots]
        ticks[index] = target - beat * PPQ
        if ticks[0] < 0 or ticks[-1] >= PPQ or any(a >= b for a, b in pairwise(ticks)):
            return None
        for size, _ in DIVISIONS:
            step = PPQ // size
            if all(t % step == 0 for t in ticks):
                return times, points, (size, [t // step for t in ticks])
        # A different subdivision can also improve an independent pick on
        # the same beat. Never disturb a shared attack to make it fit.
        if refit:
            for size, _ in DIVISIONS:
                step = PPQ // size
                if ticks[index] % step:
                    continue
                fitted = [
                    old // step
                    if old % step == 0
                    else round((t - axis[beat]) * size / (axis[beat + 1] - axis[beat]))
                    for t, old in zip(times, ticks, strict=True)
                ]
                if (
                    fitted[0] < 0
                    or fitted[-1] >= size
                    or any(a >= b for a, b in pairwise(fitted))
                ):
                    continue
                for t, old, slot in zip(times, ticks, fitted, strict=True):
                    if old == slot * step:
                        continue
                    key = round(t, 6)
                    if key in band_times or len(guitars[key]) != 1:
                        break
                    base = beat * PPQ
                    if abs(seconds(base + slot * step) - t) >= abs(
                        seconds(base + old) - t
                    ):
                        break
                else:
                    return times, points, (size, fitted)
        return None

    def seconds(tick):
        i, part = divmod(tick, PPQ)
        if i >= len(axis) - 1:
            return axis[-1]
        return axis[i] + (axis[i + 1] - axis[i]) * part / PPQ

    def can_move(track, i, target, shared_grid):
        if track is strokes:
            chord = track[i]
            old = chord[0]["tick"]
            lower = track[i - 1][0]["tick"] if i else -PPQ
            upper = (
                track[i + 1][0]["tick"] if i + 1 < len(track) else (len(axis) - 1) * PPQ
            )
            if min(target - lower, upper - target) < PPQ // 12:
                return False
            return all(
                abs(seconds(target) - n["start"])
                <= abs(seconds(old) - n["start"]) + 0.010
                or (shared_grid and abs(seconds(target) - n["start"]) <= 0.025)
                for n in chord
            )
        note = track[i]
        old = note["tick"]
        end = old + note["ticks"]
        if end - target < PPQ // 12:
            return False
        if i:
            prev = track[i - 1]
            stop = prev["tick"] + prev["ticks"]
            if stop == old:
                if target - prev["tick"] < PPQ // 12:
                    return False
                # In legato the previous release and the next attack are
                # one measured boundary. Never extend across a real gap.
                connected = shared_grid and abs(prev["end"] - note["start"]) < 1e-6
                if (
                    not connected
                    and abs(seconds(target) - prev["end"])
                    > abs(seconds(old) - prev["end"]) + 0.010
                ):
                    return False
            elif target - stop < PPQ // 16:
                return False
        return True

    # A collapsed breath can look like a legato boundary and prevent
    # alignment of the next syllable. Restore the release first.
    restore_breaths(events, seconds)

    # Two different guitarists may coincide with different instruments
    # on one drum stem. Use the existing drum position only if it improves
    # both attacks and does not merge two picks by the same player.
    for chord in strokes:
        times = {round(n["start"], 6) for n in chord} & guitars.keys()
        if (
            len(times) != 2
            or max(times) - min(times) > 0.010001
            or times & players.keys()
        ):
            continue
        refs = [ref for t in sorted(times) for ref in guitars[t]]
        if len(refs) != 2 or refs[0][0] is refs[1][0]:
            continue
        target = chord[0]["tick"]
        changes = []
        for plan, beat, j in refs:
            starts, _, (count, slots) = plan[beat]
            old = beat * PPQ + slots[j] * (PPQ // count)
            if abs(seconds(target) - starts[j]) >= abs(seconds(old) - starts[j]):
                break
            change = retime(plan, beat, j, target, refit=True)
            if change is None:
                break
            changes.append(change)
        else:
            for (plan, beat, _), change in zip(refs, changes, strict=True):
                plan[beat] = change

    for t in sorted(guitars.keys() & players.keys()):
        refs = guitars[t]
        ticks = set()
        for plan, beat, j in refs:
            count, slots = plan[beat][2]
            ticks.add(beat * PPQ + slots[j] * (PPQ // count))
        if len(ticks) != 1:
            continue
        guitar = ticks.pop()
        others = [
            (track, i, track[i][0]["tick"] if track is strokes else track[i]["tick"])
            for track, i in players[t]
        ]
        if all(old == guitar for _, _, old in others):
            continue
        options = {guitar, *(old for _, _, old in others)}
        for target in sorted(options, key=lambda tick: (abs(seconds(tick) - t), tick)):
            # A common pick and syllable may straddle the beat boundary.
            # Prefer a single written attack over a one-slot anticipation
            # when the guitar is on a straight eighth and the voice alone
            # would move. Keep real rests and syllable ends protected below.
            shared_eighth = (
                target == guitar
                and target % (PPQ // 2) == 0
                and abs(seconds(target) - t) <= 0.035
                and all(
                    old == target
                    or (track is events and abs(old - target) <= PPQ // 16)
                    for track, _, old in others
                )
            )
            # Don't invent a new subdivision across a beat or shorten a rest
            # to an interval the MusicXML writer cannot represent.
            # An exact unison can fall on opposite sides of binary and
            # triplet grids. Prefer the closer grid first. If that would
            # disturb other picks, allow a small shift on the band part.
            shared_grid = shared_eighth or (
                target == guitar
                and abs(seconds(target) - t) <= 0.025
                and all(
                    abs(old - target) <= PPQ // 16
                    and old // PPQ == target // PPQ
                    and (
                        track is events
                        or all(round(n["start"], 6) == t for n in track[i])
                    )
                    for track, i, old in others
                )
            )
            if not shared_grid and any(
                abs(seconds(target) - t) > abs(seconds(old) - t) + 0.010
                for old in options
            ):
                continue
            if not all(
                old == target or can_move(track, i, target, shared_grid)
                for track, i, old in others
            ):
                continue
            if target != guitar:
                improve = abs(seconds(target) - t) < abs(seconds(guitar) - t)
                changes = [retime(*ref, target, refit=improve) for ref in refs]
                if any(change is None for change in changes):
                    continue
                for (plan, beat, _), change in zip(refs, changes, strict=True):
                    plan[beat] = change
            for track, i, old in others:
                if old == target:
                    continue
                if track is strokes:
                    for hit in track[i]:
                        hit["tick"] = target
                else:
                    if i and track[i - 1]["tick"] + track[i - 1]["ticks"] == old:
                        track[i - 1]["ticks"] += target - old
                    track[i]["ticks"] += old - target
                    track[i]["tick"] = target
            break


def restore_breaths(events, seconds):
    """Separate rounded syllables only when the measured release improves."""
    from itertools import pairwise

    for previous, current in pairwise(events):
        boundary = current["tick"]
        if previous["tick"] + previous["ticks"] != boundary:
            continue
        gap = current["start"] - previous["end"]
        if gap < 0.055 - 1e-6:
            continue
        step = PPQ // 16
        if previous["tick"] % step or boundary % step:
            step = PPQ // 12
        before = seconds(boundary)
        after = seconds(boundary - step)
        if (
            previous["ticks"] >= 2 * step
            and (boundary - step) // PPQ == (boundary - 1) // PPQ
            and before - after <= 1.5 * gap
            and abs(after - previous["end"]) < abs(before - previous["end"])
        ):
            previous["ticks"] -= step


def append_band(root, grid, events, hits, *, gp6, bass=None):
    listing = root.find("part-list")
    write_vocals(root, listing, grid, events)
    listing[-1].find("part-name").text = "Vocal Guitar" if gp6 else "Гитара — вокал"
    first = root[-1][0]
    first.remove(first.find("attributes"))
    attributes(first, {"tuning": vocal_tuning(events), "capo": 0}, grid)
    first.insert(0, first[-1])
    del first[-1]
    if hits:
        write_drums(root, listing, grid, hits, gp6)
        if gp6:
            listing[-1].find("part-name").text = "Drums"
    if bass:
        from score_xml import write_bass
        write_bass(root, listing, grid, bass, gp6)


def kit():
    rng = np.random.default_rng(0)
    t = np.arange(16000) / 16000
    noise = rng.normal(size=len(t))
    bright = np.diff(noise, prepend=0)
    kick = np.sin(2 * np.pi * (49 * t - 2 * np.exp(-60 * t))) * np.exp(-16 * t)
    snare = (np.sin(2 * np.pi * 185 * t) + noise) * np.exp(-23 * t)
    return [
        kick,
        snare * 0.42,
        snare * 0.26,
        *[bright * 0.15 * np.exp(-t * d) for d in (65, 10, 4)],
        (bright * 0.12 + 0.18 * np.sin(2 * np.pi * 2270 * t)) * np.exp(-6 * t),
        *[(.65*np.sin(2*np.pi*(hz*t-.4*np.exp(-40*t))) + .2*np.sin(2*np.pi*1.6*hz*t))
          * np.exp(-9*t) for hz in (98, 123.47, 146.83)],
    ]


def timing_report(path, grid, events, hits):
    """Compare the notation clock with measured performance times."""
    beats = np.r_[
        np.concatenate([b["beats"][:-1] for b in grid["bars"]]),
        grid["bars"][-1]["beats"][-1],
    ]
    ticks = np.arange(len(beats)) * PPQ

    with path.open("x", encoding="utf-8-sig", newline="") as file:
        write = csv.writer(file, delimiter=";").writerow
        write(
            [
                "Партия",
                "MIDI",
                "Атака, с",
                "В партитуре, с",
                "Сдвиг, мс",
                "Сдвиг конца, мс",
            ]
        )
        from drum_score import DESKTOP_KIT as KIT

        for note in [*events, *hits]:
            t = np.interp(note["tick"], ticks, beats)
            release = ""
            if "lane" in note:
                part, pitch, _ = KIT[note["lane"]]
            else:
                part, pitch = "VocalGuitar", note["midi"]
                end = np.interp(note["tick"] + note["ticks"], ticks, beats)
                release = round(1000 * (end - note["end"]), 2)
            write(
                [
                    part,
                    pitch,
                    note["start"],
                    round(t, 5),
                    round(1000 * (t - note["start"]), 2),
                    release,
                ]
            )


def render_bass(length, bass):
    """Use the same recorded strings and nearest frets as the tab player."""
    import json
    from pathlib import Path
    from bass_score import STANDARD
    from tabs_preview import unpack_audio

    samples = {}
    assets = Path(__file__).resolve().parents[2] / "assets/bass"
    frets = [0, 3, 5, 7, 9, 12, 15, 17, 19]
    audio = np.zeros(length, dtype="f")
    for note in bass["notes"]:
        lane = 4-note["string"]
        delta = note["midi"]-STANDARD[lane]
        index = min(range(len(frets)), key=lambda i: abs(frets[i]-delta))
        if (lane, index) not in samples:
            packed = json.loads((assets/f"finger-{lane}.json").read_text())[index]
            pcm = np.frombuffer(unpack_audio(packed), "<i2").reshape(-1, 2)
            wave = resample_poly(pcm.mean(1)/32768, 1, 3)
            samples[lane, index] = np.arange(len(wave)), wave
        axis, wave = samples[lane, index]
        a = round(16000*note["start"])
        b = min(length, round(16000*note["end"]))
        if b <= a:
            continue
        t = np.arange(b-a)
        sound = np.interp(t*2**((delta-frets[index])/12), axis, wave, right=0)
        audio[a:b] += sound*np.minimum(1, (b-a-t)/160)*np.sqrt(note["velocity"]/64)
    return audio


def render_band(length, bank, grid, events, hits, *, vocal_audio=None, bass=None):
    from expression_preview import lead_sustain
    from tabs_preview import RATE

    def sample(seconds):
        return min(length, max(0, round(16000 * seconds)))

    guitar = np.zeros(length, dtype="f")
    for e in events:
        a, b = sample(e["start"]), sample(e["end"])
        pitch, axis, wave = bank[6 - e["string"]]
        j = np.arange(b - a)
        pos = j * (RATE / 16000) * 2 ** ((e["midi"] - pitch) / 12)
        sound = np.interp(pos, axis, wave, right=0)
        if vocal_audio is not None:
            # Use only the amplitude envelope of the sung vowel.
            sound = lead_sustain(sound, vocal_audio[a:b])
        guitar[a:b] += sound * np.minimum(1, (b - a - j) / 160) * e["velocity"] / 127
    yield "VocalGuitar", guitar
    if hits:
        sounds = kit()
        drums = np.zeros(length, dtype="f")
        for h in hits:
            a = sample(h["start"])
            sound = sounds[h["lane"]]
            n = min(length - a, len(sound))
            drums[a : a + n] += sound[:n] * h["velocity"] / 127
        yield "Drums", drums
    if bass:
        yield "Bass", render_bass(length, bass)
