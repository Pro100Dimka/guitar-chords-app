"""Percussion from the separator's existing 16 kHz stem and final beat clock."""
from collections import defaultdict
import wave

import numpy as np

# Kit IDs match src/components/tablature-drums.ts, independent of staff positions.
KIT = (("kick", 36, "F4"), ("snare", 38, "C5"), ("snareSoft", 38, "D5"),
       ("hat", 42, "G5"), ("hatOpen", 46, "G5"), ("cymbal", 49, "G5"),
       ("ride", 51, "F5"))
RATE = 16000
HOP = 80

# Extended lanes are enabled only for desktop arrangements.
TOMS = (("floorTom", 43, "A4"), ("midTom", 45, "B4"), ("highTom", 48, "E5"))
DESKTOP_KIT = KIT + TOMS


def tom_strokes(audio, bands, clock):
    """Find pitched drum decays supported by other strikes on the same head."""
    power = np.hypot(*bands[:2])
    centers = np.array([98., 123.47, 146.83])
    # The three desktop toms span G2 to D3. Allow a minor third of
    # detuning either way, avoiding the kick and high snare registers.
    lower, upper_limit = centers[0]/2**.25, centers[-1]*2**.25
    high_start = np.sqrt(centers[1]*centers[2])
    window = np.hanning(1600).astype("f")
    candidates, refs, exposed = [], [], []
    for i, strength in peaks(power, 15, .35):
        j = i*HOP
        if j < 1600 or j+2400 >= len(audio):
            continue
        frames = np.stack([audio[j+d:j+d+1600] for d in (-1600, -160, 640)])
        base, onset, tail = abs(np.fft.rfft(frames*window, 4096))[:, :1024]
        rise = np.maximum(0, onset-base)
        k = int(rise[:70].argmax())
        if not lower <= k*RATE/4096 <= upper_limit or tail[k] < .25*onset[k] or rise[k] < .5*onset[k]:
            continue
        # A membrane has non-harmonic modes between the fundamental and octave.
        upper = rise[round(1.35*k):round(1.9*k)].max()
        if upper <= .04*rise[k]:
            continue
        profile = rise[:130]/np.linalg.norm(rise[:130])
        candidates.append(((i-2)*HOP/RATE, k, profile, strength))
        # Muted high toms can have a weak second mode. Accept them as
        # references only when there is little new snare-wire noise.
        quiet_wires = np.linalg.norm(rise[300:]) < .25*rise[k]
        clean_high = k*RATE/4096 >= high_start and quiet_wires
        # A short fill can visit each head just once. For that weaker
        # repetition evidence, exclude kick overtones and growing tails.
        hz = k*RATE/4096
        low_mode = (hz < np.sqrt(centers[0]*centers[1])
                    and upper > .15*rise[k] and rise[k] > .8*onset[k])
        # Do not amplify separator residue to the minimum playback strength
        # without the stronger evidence of a recurring head.
        if (strength >= .2 and rise[:16].max() < .15*rise[k] and rise[k] > .6*onset[k]
                and tail[k] < 1.25*rise[k] and (quiet_wires or low_mode)
                and (clean_high or upper > .12*rise[k])):
            # The first overtone may outshine the fundamental on a hard
            # strike. A lower membrane mode must rise and sustain as well.
            head = k
            lo = max(round(lower*4096/RATE), round(k/1.9))
            hi = round(k/1.35)+1
            if hz >= high_start and lo < hi:
                mode = lo+int(rise[lo:hi].argmax())
                if (onset[mode] > onset[k] and onset[mode]**2 > 2*base[mode]**2
                        and tail[mode] > .25*onset[mode]):
                    head = mode
            exposed.append((candidates[-1][0], head, profile, strength, quiet_wires))
        if (rise[:16].max() <= .6*rise[k] and rise[k] >= .8*onset[k]
                and (upper >= .12*rise[k] or clean_high) and bands[3, i:i+10].mean() <= .15*power[i]):
            # A kick's second harmonic can dominate the fundamental.
            sub = int(rise[:k//2+4].argmax())
            octave = abs(2*sub-k) <= 2 and rise[sub] >= .25*rise[k]
            refs.append((k, profile, octave))
    short = _short_tom_fills(exposed, centers)
    if len(refs) < 3:
        return align(short, clock) if short else []
    refs = refs[::max(1, (len(refs)+511)//512)]
    keys = np.array([k for k, _, _ in refs])
    profiles = np.stack([v for _, v, _ in refs])
    # A single coincident kick must not disqualify an independent tom.
    # Reject only octave pairs that recur across the same head's tuning.
    octave = np.array([paired for _, _, paired in refs])
    if octave.sum() >= 3:
        keep = np.ones(len(keys), bool)
        for key in np.unique(keys[octave]):
            nearby = abs(keys-key) <= 2
            paired = (nearby & octave).sum()
            if paired >= 3 and 4*paired >= 3*nearby.sum():
                keep[(keys == key) & octave] = False
        keys, profiles = keys[keep], profiles[keep]
    attacks = []
    for at, k, v, strength in candidates:
        if np.sum((abs(keys-k) <= 2) & (profiles @ v > .85)) < 3:
            continue
        # Assign the nearest register in log pitch (G2, B2, D3).
        hz = k*RATE/4096
        lane = len(KIT)+int(np.argmin(abs(np.log2(hz/centers))))
        attacks.append((at, lane, max(.2, strength)))
    # A kick or a ringing drum can hide a second attack in broadband power.
    # Look only for pitches learned from repeated clear strikes in this stem.
    occupied = np.zeros(len(audio)//160+1, bool)
    for at, _, _ in attacks:
        i = round(at*100)
        occupied[max(0, i-5):i+6] = True
    spectra = _tom_spectra(audio)
    masked = _masked_toms(spectra, keys, profiles, round(lower*4096/RATE))
    for strength, i, k in sorted(masked, reverse=True):
        if occupied[i]:
            continue
        # A narrow-band match alone cannot distinguish the snare head
        # from a high tom. Check the full attack before reserving the slot.
        if k*RATE/4096 >= high_start:
            j = i*160
            if j < 1600 or j+1600 > len(audio):
                continue
            frames = audio[j-1600:j+1600].reshape(2, 1600)
            base, onset = abs(np.fft.rfft(frames*window, 4096))[:, :1024]
            rise = np.maximum(0, onset-base)
            if np.linalg.norm(rise[300:]) > .25*rise[k] or rise[k] < .5*rise[:70].max() or rise[k] <= 0:
                continue
        occupied[max(0, i-5):i+6] = True
        lane = len(KIT)+int(np.argmin(abs(np.log2(k*RATE/4096/centers))))
        attacks.append((i*.01, lane, max(.2, strength)))
    for at, lane, strength in short:
        i = round(at*100)
        if not occupied[i]:
            attacks.append((at, lane, strength))
            occupied[max(0, i-5):i+6] = True
    # peaks() yields strongest first. Alignment groups chronological attacks.
    hits = align(sorted(attacks), clock)
    extra = _floor_contacts(hits, spectra)
    if extra:
        occupied = {h["tick"] for h in hits if h["lane"] == 7}
        hits.extend(h for h in align(extra, clock) if h["tick"] not in occupied)
        hits.sort(key=lambda h: (h["tick"], h["lane"]))
        last = clock["bars"][-1]
        durations(hits, clock["pulseTicks"], last["tick"]+last["ticks"])
    return hits


def _short_tom_fills(exposed, centers):
    """Require a second matching resonance or a nearby change of head."""
    if len(exposed) < 2:
        return []
    exposed.sort(key=lambda row: row[0])
    times, keys, shapes, strengths, quiet = zip(*exposed)
    times = np.array(times)
    keys = np.array(keys)
    pitch = np.log2(keys*RATE/4096)
    register = np.argmin(abs(pitch[:, None]-np.log2(centers)), axis=1)
    # A single snare tuning can mimic a repeated high tom. Require a
    # different head close by for that register.
    bank = np.linspace(0, len(keys)-1, min(len(keys), 512), dtype=int)
    profiles = np.stack(shapes)[bank]
    hits = []
    for i, at in enumerate(times):
        lo, hi = times.searchsorted([at-.75, at+.75])
        transition = quiet[i] and np.any((register[lo:hi] != register[i])
                                         & (abs(pitch[lo:hi]-pitch[i]) > .15))
        if not transition:
            if register[i] == 2:
                continue
            peers = (bank != i) & (abs(keys[bank]-keys[i]) <= 2)
            if not np.any(profiles[peers] @ shapes[i] > .9):
                continue
        hits.append((float(at), len(KIT)+int(register[i]), strengths[i]))
    return hits


def _tom_spectra(audio):
    frames = np.lib.stride_tricks.sliding_window_view(audio, 1280)[::160]
    window = np.hanning(1280).astype("f")
    spectra = np.empty((len(frames), 90), dtype="f")
    for start in range(0, len(frames), 256):
        block = frames[start:start+256]*window
        spectra[start:start+len(block)] = abs(np.fft.rfft(block, 4096))[:, :90]
    return spectra


def _floor_contacts(hits, spectra):
    """Look for a second head under a kick or another tom, using this kit's resonances."""
    times = np.array(sorted(h["start"]*100 for h in hits if h["lane"] == 7))
    refs = np.rint(times).astype(int)
    refs = refs[(refs > 9) & (refs < len(spectra)-10)]-1
    if len(refs) < 3:
        return []
    refs = refs[::(len(refs)+255)//256]
    # 82–109 Hz fundamental. Leave the other toms' fundamentals out of
    # the comparison and check the upper resonances independently.
    track = spectra[:, 21:29].max(1)
    rise = track-np.roll(track, 6)
    peaks = np.flatnonzero((rise > .3*track) & (rise >= np.roll(rise, 1)) & (rise > np.roll(rise, -1)))
    peaks = peaks[(peaks > 8) & (peaks < len(track)-10)]
    edges = np.r_[-np.inf, times, np.inf]
    j = times.searchsorted(peaks+1)
    peaks = peaks[np.minimum(peaks+1-edges[j], edges[j+1]-peaks-1) > 6]
    if not len(peaks):
        return []
    ix = np.r_[refs, peaks]
    delta = np.maximum(0, spectra[ix]-spectra[ix-6])
    head = delta[:, 21:29].max(1)
    n = len(refs)
    scale = np.median(head[:n])
    if scale <= 1e-8:
        return []
    strong = ((head[n:] > .15*scale) & (delta[n:, 32:48].max(1) > .08*head[n:])
              & (track[peaks+4] > .4*track[peaks]) & (head[n:] > .85*delta[n:, 18:32].max(1)))
    matches = np.flatnonzero(strong)
    low, high = delta[:, 18:32], delta[:, 48:90]
    for band in (low, high):
        band /= np.maximum(1e-8, np.linalg.norm(band, axis=1, keepdims=True))
    blocked = np.zeros(len(track), bool)
    found = []
    for start in range(0, len(matches), 128):
        batch = matches[start:start+128]
        same = ((low[n+batch] @ low[:n].T > .92) & (high[n+batch] @ high[:n].T > .7))
        found.extend(batch[same.sum(1) >= 3])
    added = []
    for k in sorted(found, key=lambda k: -rise[peaks[k]]):
        i = peaks[k]
        if not blocked[i]:
            blocked[i-6:i+7] = True
            added.append(((i+1)*.01, 7, float(np.clip(.55*head[n+k]/scale, .2, 1))))
    return sorted(added)


def _masked_toms(spectra, keys, profiles, first_bin):
    """Check the rising spectrum above the kick, with 10 ms time resolution."""
    spectra = spectra[:, :80]
    recurring = [key for key in np.unique(keys) if np.sum(abs(keys-key) <= 2) >= 3]
    for key in recurring:
        track = spectra[:, key]
        lo = key-5
        refs = profiles[abs(keys-key) <= 2, lo:80]
        refs = refs/np.maximum(np.linalg.norm(refs, axis=1, keepdims=True), 1e-8)
        for i, strength in peaks(track, 7, .4):
            if i < 7 or i+4 >= len(track) or track[i+4] < .35*track[i]:
                continue
            rise = np.maximum(0, spectra[i]-spectra[i-6])
            k = key-3+int(np.argmax(rise[key-3:key+4]))
            if abs(k-key) > 2 or rise[k] < .3*track[i] or rise[k] < .65*rise[lo:].max():
                continue
            # Ignore the kick but keep the lower head in the comparison.
            # Its upper mode must not become a second, higher drum.
            if k > first_bin+5 and rise[first_bin:k].max() > 2*rise[k]:
                continue
            modes = slice(round(1.35*k), round(1.9*k))
            # Abrupt starts leak into adjacent bins. Require a membrane
            # mode in the decay too, after the window has cleared the onset.
            if (rise[modes].max() < .05*rise[k] or
                    spectra[i+4, modes].max() < .04*track[i+4]):
                continue
            v = rise[lo:]
            if np.sum(refs @ v > .85*np.linalg.norm(v)) >= 3:
                yield strength, i+1, k


def merge_toms(hits, toms, bands):
    """Keep coincident snare hits when the wires support a second attack."""
    if not toms:
        return
    heads = {h["tick"]: h["start"] for h in toms}
    kicks = {h["tick"] for h in hits if h["lane"] == 0}

    def masked_snare(hit):
        # A simultaneous kick also contributes to body energy and makes
        # the wire-to-body comparison unreliable.
        if hit["lane"] not in (1, 2) or hit["tick"] in kicks:
            return False
        at = heads.get(hit["tick"])
        if at is None or abs(hit["start"]-at) > .025:
            return False
        i = round(at*RATE/HOP)
        contact = bands[:, max(0, i-2):i+12]
        if not contact.size:
            return False
        body = contact[1].max()
        return max(contact[2].max(), contact[3].max()) < .25*body

    hits[:] = [h for h in hits if not masked_snare(h)]
    hits.extend(toms)
    hits.sort(key=lambda h: (h["tick"], h["lane"]))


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


def peaks(signal, spacing, contrast=.42):
    """Positive attack against the preceding 30 ms, ignoring ringing tails."""
    prior = np.pad(signal, (7, 0))
    base = (prior[:-7]+prior[1:-6]+prior[2:-5])/3
    rise = signal-base
    ref = max(.001, np.percentile(rise, 99.5), .18*rise.max())
    candidates = np.flatnonzero((rise > .06*ref) & (rise > contrast*signal)
                                & (rise >= np.r_[0, rise[:-1]]) & (rise > np.r_[rise[1:], 0]))
    blocked = np.zeros(len(signal), bool)
    for i in candidates[np.argsort(-rise[candidates])]:
        if not blocked[i]:
            blocked[max(0, i-spacing+1):i+spacing] = True
            yield int(i), float(rise[i]/ref)


def metal_hit(top, i, strength, k, s, n, h, ring):
    """Separate sustained metal from the short click of a simultaneous drum."""
    # Compare the tail to both the attack and the preceding wash. A fresh
    # crash can build after the transient, a beater click dies within 40 ms.
    before = top[max(0, i-16):max(0, i-5)]
    after = top[i+9:i+26]
    prior = float(np.median(before)) if len(before) else 0.
    tail = float(np.median(after)) if len(after) else 0.
    residual = max(0., tail-.65*prior)
    if h < max(.0004, .58*n, .07*s):
        return None
    if s > 1.4*n and ring > .25*n and h < 1.45*n and k < s:
        # Allow a wash behind a snare if it outlasts the snares' own wires.
        if tail < .35*h or residual < .22*h or h < .7*n:
            return None
        strength *= .5
    if k > s and h < .35*k and h < 2.5*n:
        # A strong kick often has more top-end attack than a real hat.
        # Only credit energy still audible above the existing decay.
        if residual < .035*k:
            return None
        strength *= min(1., (residual/(.115*k))**1.6)
    if tail > .32*h and residual > .16*h:
        long = top[i+33:i+56]
        if strength > .7 and len(long) and np.median(long) > .25*h:
            return 5, strength
        return 4, strength
    return 3, strength


def detect(audio, bands=None):
    if bands is None:
        bands = envelopes(audio)
    level = np.sqrt((bands*bands).sum(axis=0))
    if np.percentile(level, 20) >= .6*level.max():
        return []
    low, body, mid, noise, top = bands
    attacks = []
    for lane, band in ((0, low), (1, np.sqrt(body*noise)), (2, body), (3, top)):
        for i, strength in peaks(band, 13 if lane == 0 else 10, .27 if lane == 0 else .42):
            a = max(0, i-4)
            b = i+5
            k, s, m, n, h = (v[a:b].max() for v in (low, body, mid, noise, top))
            decay = slice(i+5, i+14)
            sustain = low[decay].mean() if i+5 < len(low) else 0
            ring = body[decay].mean() if i+5 < len(body) else 0
            voice = lane
            if lane == 0:
                if i >= 7 and low[i-7:i-4].mean() > .58*low[i]:
                    if max(s, n) < .18*k or s < 2*body[i-7:i-4].mean():
                        continue
                if k < max(.001, .55*m) or max(s, m, n) < .035*k:
                    continue
                if k < .85*s and sustain < max(.45*k, 1.2*ring):
                    continue
            elif lane == 1:
                if n < max(.0006, .08*s, .3*h) or s < .23*n or m < .12*n:
                    continue
                # A kick's beater also produces a short broadband click.
                # Require residual snare energy after a dominant low attack.
                if sustain > .45*k and ring < .08*k and m < .3*k:
                    continue
                if k > s and ring < .21*k:
                    # A layered snare may have very little fundamental left
                    # but a distinct midrange crack above the low drum.
                    if m < max(.31*k, .72*s) or n < .13*k:
                        continue
                    strength *= .75
                if i >= 9:
                    wire_rise = n-noise[i-9:i-2].mean()
                    if wire_rise < .15*n and ring > .35*s:
                        continue
                    if wire_rise < .12*s and ring > .35*s:
                        strength *= .58
            elif lane == 2:
                # Muted strokes have a resonant body and hardly any wires.
                # Require a clean attack, not a second hit in a ringing drum.
                if (s < max(.002, 1.25*k, 4*n) or m < .04*s or ring > .45*s
                        or (i >= 8 and body[i-8:i-3].mean() > .18*s)):
                    continue
                strength = min(.4, strength)
            else:
                metal = metal_hit(top, i, strength, k, s, n, h, ring)
                if not metal:
                    continue
                voice, strength = metal
            # Backtrack from the peak to the leading edge, including sample zero.
            j = i
            while j > max(0, i-6) and band[j-1] > .32*band[i]:
                j -= 1
            at = max(0., (j+1)*HOP/RATE if j else 0.)
            attacks.append((at, voice, strength))
    return sorted(attacks)


def upper_band(path):
    """10 ms energy above the 16 kHz rhythm signal's Nyquist frequency."""
    if path is None or not path.is_file():
        return None
    window = np.hanning(441).astype("f")
    energy = []
    with wave.open(str(path), "rb") as stream:
        if (stream.getframerate(), stream.getsampwidth(), stream.getnchannels()) != (44100, 3, 2):
            return None
        while data := stream.readframes(441*256):
            count = len(data)//(441*6)
            if not count:
                break
            pcm = np.ndarray((count, 441, 2), "<i4", b"\0"+data, strides=(2646, 6, 3))
            mono = np.add(pcm[:, :, 0] >> 8, pcm[:, :, 1] >> 8, dtype="f") * 2**-24
            high = np.fft.rfft(mono*window, axis=1)[:, 86:165]
            energy.extend(np.linalg.norm(high, axis=1))
    if len(energy) < 30:
        return None
    level = np.convolve(energy, [.25, .5, .25], mode="same")
    ref = np.percentile(level, 99.5)
    return level/ref if ref > .04 else None


def quiet_hats(bands, high):
    """Filtered sections can have closed hats entirely below 8 kHz."""
    low, body, mid, noise, top = bands
    for i, strength in peaks(top, 14):
        j = i//2
        if j+6 >= len(high) or high[max(0, j-6):j+6].max() > .07:
            continue
        a = slice(max(0, i-5), i+6)
        h = top[i]
        if (strength < .085 or h < max(.001, .7*noise[a].max(), .10*low[a].max())
                or mid[a].max() > .75*h or body[a].max() > low[a].max()+h):
            continue
        if top[i+8:i+15].mean() > .52*h:
            continue
        yield max(0., (i-2)*HOP/RATE), 3, min(.45, .16+.55*strength)


def metal_runs(high, bands, clock):
    """Recover subdued attacks inside a run, checking both sides of each hit."""
    times = np.array([t for b in clock["bars"] for t in b["beats"][:-1]]
                     + [clock["bars"][-1]["beats"][-1]])
    pulse = clock["pulseTicks"]
    step = 120
    grid = np.rint(100*np.interp(np.arange(0, (len(times)-1)*pulse, step)/pulse,
                                  np.arange(len(times)), times)).astype(int)
    events = {}
    for j, strength in peaks(high, 8, .27):
        if j < 7 or j+8 >= len(high) or high[j] < .18 or strength < .17:
            continue
        before = high[j-6:j-2].mean()
        after = high[j+4:j+8].mean()
        # A filtered closed hat has a clear start and stop in both bands.
        # A continuing splash between hits shouldn't generate extra notes.
        if (before > .45*high[j] or after > .73*high[j] or 2*j+5 > bands.shape[1] or
                bands[-1, 2*j-5:2*j+5].max() < .001):
            continue
        index = int(grid.searchsorted(j))
        if index and (index == len(grid) or j-grid[index-1] < grid[index]-j):
            index -= 1
        if abs(j-grid[index]) <= 4:
            events[index] = (j, strength)
    for index, (j, strength) in events.items():
        if sum(index+k in events for k in (-4, -3, -2, -1, 1, 2, 3, 4)) >= 2:
            yield j/100, 3, min(.55, .13+strength*.35)


def swelling_run(drums, high):
    """Find regular swells whose peaks lag the stick by many frames."""
    for a, b, c in zip(drums, drums[1:], drums[2:]):
        interval = b-a
        if not .15 <= interval <= .55 or abs(c-b-interval) > .12*interval:
            continue
        # Compare the local trough with the body of each stroke. Suppress
        # the entire inference if a single beat lacks acoustic support.
        run = []
        for at in (a, b, c):
            i = round(at*100)
            end = i+round(interval*70)
            if i < 2 or end > len(high):
                break
            low = high[i-2:i+5].min()
            body = high[i+6:end].mean()
            if body < max(.24, 1.55*low) or body-low < .12:
                break
            run.append((float(at), 4, min(.65, body*.8)))
        if len(run) == 3:
            yield from run


def review_cymbals(attacks, high, bands=None, clock=None):
    """Look for fresh metal over the previous wash, including masked strokes."""
    if high is None:
        return attacks
    reviewed = [hit for hit in attacks if hit[1] < 3]
    drums = np.array([at for at, _, strength in reviewed if strength >= .2])

    def nearest_drum(at):
        j = int(drums.searchsorted(at))
        return min(drums[max(0, j-1):j+1], key=lambda t: abs(t-at), default=-1.)
    candidates = list(quiet_hats(bands, high)) if bands is not None else []
    if bands is not None and clock:
        candidates.extend(metal_runs(high, bands, clock))
        candidates.extend(swelling_run(drums, high))
    for at, lane, strength in attacks:
        if lane < 3:
            continue
        i = round(at*100)
        if i+3 >= len(high):
            continue
        base = high[max(0, i-8):max(0, i-1)]
        rise = high[i:i+8].max()-(base.mean() if len(base) else 0.)
        # A continuous cymbal tail under a new snare is not a new attack.
        if rise < .09 and abs(nearest_drum(at)-at) < .035:
            continue
        candidates.append((at, lane, strength))
    # A broad crash may swell for several frames after the stick strikes.
    # Keep its onset anchored to the nearby drum, not to the loudest frame.
    for i, strength in peaks(high, 9, .38):
        if i+8 >= len(high) or high[i] < .19 or strength < .32:
            continue
        onset = i
        while onset > max(0, i-8) and high[onset-1] >= .55*high[i]:
            onset -= 1
        at = onset/100
        nearest = nearest_drum(at)
        prior = high[max(0, i-12):max(0, i-4)]
        base = prior.mean() if len(prior) else 0.
        if -.015 <= at-nearest <= .085:
            at = float(nearest)
        elif base > .12 or strength < .47:
            continue
        if high[i]-base < .16:
            continue
        tail = high[i+4:i+11].mean()
        # A closed hat can be over in 40 ms. Look for a distinct short
        # burst above the preceding noise floor before rejecting it.
        short = high[max(0, i-1):i+3].mean()
        if tail < .15*high[i] and (short < .23 or base > .12):
            continue
        voice = 4 if tail > .37*high[i] else 3
        if tail > .5 and base < .12 and high[i+10:i+22].size and high[i+10:i+22].mean() > .35:
            voice = 5
        candidates.append((at, voice, min(.75, .55*strength)))
    # Detect sustained swells separately from the sharp stick transients.
    # A single swell can peak long after the actual stroke.
    smooth = np.convolve(high, np.ones(6)/6, mode="same")
    for i, strength in peaks(smooth, 16, .4):
        if i < 8 or i+10 >= len(high) or smooth[i]-smooth[i-8] < .27:
            continue
        if smooth[i+4] < .45*smooth[i]:
            continue
        onset = i
        while onset > i-8 and smooth[onset-1] > smooth[i-8]+.2*(smooth[i]-smooth[i-8]):
            onset -= 1
        at = onset/100
        nearest = nearest_drum(at)
        if -.025 <= at-nearest <= .065:
            at = float(nearest)
        candidates.append((at, 4, min(.58, strength*.42)))
    occupied = np.zeros(len(high)+1, bool)
    for at, lane, strength in sorted(candidates, key=lambda item: -item[2]):
        # Different spectral bands of one stroke should use the same tick.
        near = nearest_drum(at)
        if -.018 <= at-near <= .045:
            at = float(near)
        i = round(at*100)
        if not occupied[i]:
            reviewed.append((at, lane, strength))
            occupied[max(0, i-10):i+11] = True
    return sorted(reviewed)


def repeated_hat(tick, unit, best):
    """Quiet offbeats can repeat within a bar without a loud reference hit."""
    if tick % unit not in ((240, 480) if unit == 720 else (unit//2,)):
        return False
    neighbors = 0
    for offset in (-3, -2, -1, 1, 2, 3):
        other = tick + offset*unit
        if (other, 3) in best:
            neighbors += 1
    return neighbors >= 2


def align(attacks, clock, quiet=None):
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
            key = (tick, 1 if lane == 2 else min(3, lane))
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
            if matches < 2 and not (family == 3 and repeated_hat(tick, unit, best)):
                if family == 1 and quiet is not None:
                    quiet.append(dict(tick=tick, lane=2, start=at, velocity=round(112*strength**.55)))
                continue
        velocity = min(127, round(112*strength**.55))
        if lane == 1 and velocity < 60:
            lane = 2
        hits.append(dict(tick=tick, lane=lane, velocity=velocity, start=at))
    return durations(hits, unit, end)


def durations(hits, unit, end):
    next_tick = end
    for i in range(len(hits)-1, -1, -1):
        tick = hits[i]["tick"]
        if i+1 < len(hits) and hits[i+1]["tick"] != tick:
            next_tick = hits[i+1]["tick"]
        hits[i]["ticks"] = min(120, next_tick-tick, unit-tick%unit)
    return hits


def recurring_strokes(bars, anchors, weak):
    """Require the same accent pattern in two other bars for marginal attacks."""
    patterns = []
    for bar in bars:
        start = bar["tick"]
        slots = range(start, start+bar["ticks"], 120)
        accents = {t-start for t in slots if t in anchors}
        strokes = {t-start for t in slots if t in weak}
        patterns.append((accents, strokes))
    votes = set()
    for i, (accents, strokes) in enumerate(patterns):
        if len(accents) < 3 or not strokes:
            continue
        matches = [(a, s) for n, (a, s) in enumerate(patterns)
                   if i != n and bars[i]["ticks"] == bars[n]["ticks"]
                   and len(a & accents)*3 >= 2*max(len(a), len(accents))]
        for offset in strokes:
            if (any(offset in a for a, _ in matches)
                    and sum(offset in a or offset in s for a, s in matches) >= 2):
                votes.add(bars[i]["tick"]+offset)
    return votes


def soft_subdivisions(metal, clock, high, bands):
    """Follow quieter subdivisions even when the stem loses its upper octave."""
    times = [t for bar in clock["bars"] for t in bar["beats"][:-1]]
    times.append(clock["bars"][-1]["beats"][-1])
    unit = clock["pulseTicks"]
    low, _, mid, noise, top = bands
    # Use the local attack, not a fixed fraction of the loudest crash.
    candidates = {}
    weak = {}
    clean = set()
    for tick in range(0, (len(times)-1)*unit, 120):
        pulse, frac = divmod(tick, unit)
        at = times[pulse]+(times[pulse+1]-times[pulse])*frac/unit
        i = round(at*200)
        radius = min(10, round((times[pulse+1]-times[pulse])*100*120/unit))
        if radius < 2 or i < 24 or i+24 >= min(len(top), 2*len(high)):
            continue
        start, end = i-radius, i+radius+1
        # A ringing snare can be louder than the next closed hat. Measure
        # against the local dip, rather than choosing the loudest frame.
        baseline = np.minimum(top[start-7:end-7], top[start-4:end-4])
        j = start+int(np.argmax(top[start:end]-.9*baseline))
        h = top[j]
        prior = min(top[j-12:j-5].mean(), top[j-6:j-3].mean(), top[j-4:j-1].mean())
        rise = h-prior
        if rise < max(.0009, .27*h) or top[j-2:j+3].mean() < .45*h:
            continue
        region = slice(j-3, j+5)
        wires = noise[region].max()
        mids = mid[region].max()
        sub = low[region].max()
        k = j//2
        bright = high[k-2:k+5].max()-high[k-7:k-3].mean()
        # Low-pass sections can retain only the 4–8 kHz stick transient.
        # Look for an isolated metallic tick or a bright layer over a drum.
        filtered = high[k-4:k+6].max() < .075
        if not filtered and h < .14*sub and mids > h and bright < .25:
            # A bright beater alternating with a dry kick isn't a hat line.
            continue
        if (not filtered and bright > max(.025, .12*high[k-7:k-3].mean()) and rise > .008
                and h > max(1.1*wires, .8*mids, .10*sub)):
            weak[tick] = (j, rise, bright)
        if filtered:
            if h < max(.28*wires, .22*mids, .023*sub) or rise < .33*h:
                continue
        elif (bright < max(.08, .65*high[k-7:k-3].mean())
              or h < max(.43*wires, .23*mids, .065*sub)):
            continue
        if tick % 240 and (filtered or bright < .15):
            continue
        if (h > .48*wires and h > .75*mids
                and (sub < (23 if filtered else 6)*h or bright > .12)):
            clean.add(tick)
        candidates[tick] = (j, rise, bright)

    # Only actual attacks can support a pattern. Do not feed inferred hits
    # into the votes, or extend a pattern across a rest.
    known = set(metal)
    recurring = recurring_strokes(clock["bars"], known | candidates.keys(), weak.keys())
    for tick in recurring:
        candidates[tick] = weak[tick]
    evidence = known | candidates.keys()
    for tick, (j, rise, bright) in candidates.items():
        if tick in known or any(tick+k in known for k in (-80, -40, 40, 80)):
            continue
        if tick % 240 and not any(
                tick+k in known or tick+k in clean for k in (-480, -240, 240, 480)):
            continue
        for step in ((120,) if tick % 240 else (240, 120)):
            neighbors = {tick+k*step for k in (-4, -3, -2, -1, 1, 2, 3, 4)}
            support = neighbors & evidence
            if len(support) < 4 or not ({tick-step, tick+step} & support):
                continue
            if tick not in recurring and len((neighbors | {tick}) & clean) < 2:
                continue
            velocity = min(58, round(18+116*np.sqrt(rise)+18*max(0., bright)))
            metal[tick] = dict(tick=tick, start=(j-2)/200, lane=3, velocity=velocity)
            break


def recover_metal(metal, clock, high, bands):
    """Review isolated gaps in repeated subdivisions using only cymbal evidence."""
    times = [t for bar in clock["bars"] for t in bar["beats"][:-1]]
    times.append(clock["bars"][-1]["beats"][-1])
    unit = clock["pulseTicks"]
    ticks = sorted(metal)
    for a, b in zip(ticks, ticks[1:]):
        step = (b-a)//2
        if step not in (120, 160, 240, 360, 480, 720) or b-a != 2*step:
            continue
        if a-step not in metal or b+step not in metal:
            continue
        tick = a+step
        pulse, offset = divmod(tick, unit)
        seconds = times[pulse]+(times[pulse+1]-times[pulse])*offset/unit
        i = round(seconds*100)
        if i < 9 or i+8 >= len(high) or 2*i+10 >= bands.shape[1]:
            continue
        j = i-3+int(high[i-3:i+5].argmax())
        rise = high[j]-high[j-6:j-2].mean()
        top = bands[-1]
        burst = top[2*i-6:2*i+10].max()
        if (rise < .09 or high[j] < .15 or burst < .001
                or burst < 1.35*top[2*i-16:2*i-6].mean()):
            continue
        metal[tick] = dict(tick=tick, start=(j-1)/100, lane=3,
                           velocity=min(78, round(38+85*rise)))


def cymbal_voices(metal, high, audio):
    """Measure each ring up to the next attack, then check its local rhythm."""
    ticks = sorted(metal)
    window = np.hanning(1024).astype("f")
    ringing = {}
    for idx, tick in enumerate(ticks):
        hit = metal[tick]
        at = hit["start"]
        until = metal[ticks[idx+1]]["start"] if idx+1 < len(ticks) else at+.3
        i = round(at*100)
        end = min(round(until*100)-2, i+24, len(high))
        if end-i < 9:
            continue
        peak = high[i:i+6].max()
        if peak < .09:
            continue
        tail = high[i+6:end].mean()
        floor = high[max(0, i-9):i].mean() if i else 0.
        if tail < .29*peak and tail < .16:
            hit["lane"] = 3
            continue
        if tail < .13:
            if tail < .5*peak:
                hit["lane"] = 3
            continue
        # A ride tends to leave stable narrow partials. Average spectra
        # after the stick transient to reduce kick/snare contamination.
        data = audio[(i+2)*160:end*160]
        if len(data) < len(window):
            continue
        frames = np.lib.stride_tricks.sliding_window_view(data, len(window))[::320]
        spectrum = np.abs(np.fft.rfft(frames*window))[:, 120:480].mean(axis=0)
        prominence = spectrum.max()/max(1e-6, spectrum.mean())
        ringing[tick] = (prominence, tail)
        if tail > .43 and tail > 2.4*floor and high[i:end].max() > .6:
            hit["lane"] = 5
        elif hit["lane"] == 5 or tail > max(.52*peak, 1.5*floor, .20):
            hit["lane"] = 4
    for tick, (prominence, tail) in ringing.items():
        if tail < .18:
            continue
        for step in (120, 160, 240, 360, 480, 720):
            neighbors = [ringing[tick+k*step] for k in (-2, -1, 1, 2)
                         if tick+k*step in ringing]
            if len(neighbors) < 2:
                continue
            tones = [p for p, level in neighbors if level >= .18]
            if len(tones) < 2:
                continue
            # Retain a distinct accent, but don't mistake a regular series
            # of sustained strokes for separate crash accents.
            if metal[tick]["lane"] == 5 and (tick-step not in ringing
                    or tail > 1.45*np.median([level for _, level in neighbors])):
                continue
            if (prominence >= 3.3 and max(tones) >= 3.3
                    or sum(p >= 3.3 for p in tones) >= 2 and prominence >= 2.4):
                metal[tick]["lane"] = 6
                break


def phrase_cymbals(metal, drums, clock, bands):
    """Stabilize the pulse and accents of repeated bars, keeping fills local."""
    bars = clock["bars"]
    unit = clock["pulseTicks"]
    # Take one snapshot so corrections cannot propagate into the next section.
    patterns = [{} for _ in bars]
    backing = [set() for _ in bars]
    starts = np.array([bar["tick"] for bar in bars])
    for hit in [*drums, *metal.values()]:
        i = int(starts.searchsorted(hit["tick"], side="right"))-1
        offset = hit["tick"]-bars[i]["tick"]
        if hit["lane"] < 3:
            backing[i].add(offset)
        else:
            patterns[i][offset] = hit

    def similar(a, b, fraction):
        return len(a & b) >= fraction*max(len(a), len(b))

    for i, bar in enumerate(bars):
        size = bar["ticks"]
        notes = patterns[i]
        beats = bar["beats"]
        if (bar.get("pickup") or size < 3*unit or size != unit*(len(beats)-1)
                or len(notes) < 3 or any(t % 120 for t in notes)):
            continue
        # Sliding phrases include the other side of a bar line, without
        # assuming the intro or pickup starts a four-bar cycle.
        nearby = [j for j in range(max(0, i-8), min(i+9, len(bars)))
                  if bars[j]["ticks"] == size and len(patterns[j]) >= 3
                  and not bars[j].get("pickup")]
        group = []
        for step in (240, unit):
            pulse = set(range(0, size, step))
            def regular(j):
                row = patterns[j]
                return (len(row.keys() & pulse) >= .75*len(pulse)
                        and len(row.keys()-pulse) <= (1 if step == 240 else 4))
            if not regular(i):
                continue
            group = [j for j in nearby if regular(j) and abs(i-j) <= 3
                     and similar(backing[i], backing[j], .65)]
            consecutive = any({n, n+1, n+2}.issubset(group) for n in (i-2, i-1, i))
            stable = sum(len(patterns[j].keys()-pulse) <= 1 for j in group)
            ride = step == unit and all(
                sum(h["lane"] == 6 for h in patterns[j].values()) >= 2 for j in group)
            if consecutive and (stable >= 2 or ride):
                break
        else:
            # Syncopation must recur at the same offsets over similar drums.
            # Use the same representative bar for adjacent variations.
            # Comparing each bar only with itself as the reference causes
            # borderline offbeats to alternate between present and absent.
            def matches(j, n):
                return (similar(backing[j], backing[n], .8)
                        and similar(patterns[j].keys(), patterns[n].keys(), .55))

            clusters = [[n for n in nearby if matches(j, n)]
                        for j in nearby if matches(i, j)]
            group = max(clusters, key=len, default=[])
            if len(group) < 3:
                continue
            pulse = {t for j in group for t in patterns[j]
                     if sum(t in patterns[n] for n in group) >= .62*len(group)}
            if len(pulse) < 3 or not similar(notes.keys(), pulse, .55):
                continue
            step = None

        others = [patterns[j] for j in group if j != i]
        if len(backing[i]) >= np.median([len(backing[j]) for j in group if j != i])+2:
            continue
        open_run = step == 240 and sum(h["lane"] == 4 for h in notes.values()) >= 3
        ride_run = step == unit and sum(h["lane"] == 6 for h in notes.values()) >= len(pulse)/2
        # Protect a fill or break where the backing itself changes.
        for t in sorted(notes.keys() | pulse):
            tick = bar["tick"]+t
            hit = notes.get(t)
            beat, offset = divmod(t, unit)
            local = {v for v in backing[i] if v//unit == beat}
            if not local and not any(v//unit == beat for v in notes):
                continue
            if len(local) >= 3 and all(len([v for v in backing[j] if v//unit == beat])
                                       < len(local) for j in group if j != i):
                continue
            refs = [row[t] for row in others if t in row]
            if hit and (hit["lane"] == 5 or (hit["lane"] == 4 and open_run)):
                continue
            if t not in pulse:
                if hit and len(refs)+1 < .62*len(group) and hit["velocity"] < 65:
                    del metal[tick]
                continue
            if not refs:
                continue
            voices = [h["lane"] for h in refs if h["lane"] != 5]
            if not voices:
                continue
            lane = max(sorted(set(voices)), key=voices.count)
            if ride_run:
                lane = 6
            velocity = int(np.median([h["velocity"] for h in refs]))
            if not hit:
                at = beats[beat]+(beats[beat+1]-beats[beat])*offset/unit
                frame = round(at*200)
                if frame < 10 or frame+12 >= bands.shape[1]:
                    continue
                # Never bridge a silent break or extend a phrase into a fill.
                if bands[-1, frame-10:frame+12].max() < .00065:
                    continue
                if not step and len(refs) < 2:
                    continue
                metal[tick] = dict(tick=tick, lane=lane, start=at,
                                   velocity=max(20, round(.78*velocity)))
            elif len(refs) >= 2 or (lane == 6 and step == unit):
                majority = voices.count(lane) > len(voices)/2
                if ride_run or (majority and (hit["velocity"] < 80 or voices.count(lane) >= 4)):
                    hit = dict(hit, lane=lane)
                metal[tick] = dict(hit, velocity=round(.55*hit["velocity"]+.45*velocity))


def review_groove(metal, drums, clock, high, bands):
    """Compare sustained timekeeping, short responses and drum rolls separately."""
    unit = clock["pulseTicks"]
    times = [t for bar in clock["bars"] for t in bar["beats"][:-1]]
    times.append(clock["bars"][-1]["beats"][-1])
    backing = {h["tick"] for h in drums}
    bar_ticks = max(b["ticks"] for b in clock["bars"])
    original = dict(metal)
    steps = {}
    for tick in range(0, unit*(len(times)-1), 120):
        pulse, fraction = divmod(tick, unit)
        at = times[pulse]+(times[pulse+1]-times[pulse])*fraction/unit
        i = round(at*100)
        if i < 10 or i+22 >= min(len(high), bands.shape[1]//2):
            continue
        steps[tick] = i
    sustained = set()
    responses = {}
    dry = set()
    muted = {}
    for tick, i in steps.items():
        low, body, mid, wire, top = bands[:, 2*i-9:2*i+18].max(axis=1)
        peak = high[i-4:i+8].max()
        tail = high[i+6:i+15].mean()
        floor = high[i-9:i-3].mean()
        if tick % unit == 0:
            if peak > .27 and tail > .21 and top > .035:
                sustained.add(tick)
            if (peak < .025 and body > .12 and body > 1.5*low and
                    wire < .12*body and mid > .025 and tick not in backing):
                muted[tick] = i
        if tick % unit == unit//2 and tick not in backing:
            # Weak offbeats after a kick can peak 60–90 ms late.
            prior = bands[-1, 2*i-17:2*i-9].mean()
            if (top > max(.0014, 1.1*prior, .14*mid, .17*wire)
                    and low < .14 and body < .075 and floor < .2):
                responses[tick] = min(46, round(17+145*np.sqrt(top)))
        if ((tick in original or (tick % 240 == 0 and wire > .045))
                and low < .08 and body < .075 and mid > .055
                and mid > 1.45*top and tail < .18 and floor < .05):
            dry.add(tick)

    for tick, i in steps.items():
        hit = original.get(tick)
        base = tick-tick%unit
        regular = (sum(base+k*unit in sustained for k in range(-3, 4)) >= 4
                   and sum(base+k*120 in backing for k in range(-6, 7)) <= 7)
        if tick in sustained and regular:
            series = [original[tick+k*unit] for k in (-3, -2, -1, 1, 2, 3)
                      if tick+k*unit in sustained and tick+k*unit in original]
            if (len(series) >= 2 and any(tick+n*unit in sustained for n in (-1, 1))
                    and not hit and tick in backing and not any(
                        tick+delta in original for delta in (-80, -60, -40, 40, 60, 80))):
                lane = 6 if any(h["lane"] == 6 for h in series) else 4
                metal[tick] = dict(tick=tick, start=i/100, lane=lane,
                                   velocity=round(.8*np.median([h["velocity"] for h in series])))
        if tick in responses and not hit:
            run = [tick+k*unit for k in range(-3, 4)]
            if (sum(t in responses for t in run) >= 3
                    and sum(t-unit//2 in backing for t in run) >= 4
                    and (sum(t in backing for t in run) <= 1
                         or all(tick-k*unit in responses for k in (1, 2, 3)))
                    and sum(t-unit//2 in sustained for t in run) < 2):
                metal[tick] = dict(tick=tick, start=i/100, lane=3, velocity=responses[tick])
        # A band-limited roll may leave only its low drum body. Keep that
        # pulse on muted percussion rather than inventing an open hat.
        if tick in muted and sum(tick+k*unit in muted for k in (-2, -1, 1, 2)) >= 2:
            drums.append(dict(tick=tick, start=i/100, lane=2, velocity=38))
        if tick in dry and sum(tick+k*240 in dry for k in (-2, -1, 1, 2)) >= 2:
            metal.pop(tick, None)
            if tick not in backing:
                drums.append(dict(tick=tick, start=i/100, lane=2, velocity=48))
            continue
        if not hit or hit["lane"] == 5:
            continue
        if tick in backing and hit["lane"] in (3, 4):
            # A roll can keep a real accent while leaking snare transients
            # into every intervening subdivision. Soften those doubles.
            run = [tick+k*120 for k in range(-4, 5)]
            if (sum(t in backing for t in run) >= 7
                    and sum(t in original for t in run) >= 6
                    and tick % unit):
                metal[tick] = dict(hit, velocity=max(16, round(hit["velocity"]*.55)))
        if tick in backing and high[i-5:i+8].max() < .04:
            # Filtered stick noise needs a running subdivision, not just a
            # few consecutive kick clicks at the start of a quiet section.
            if sum(tick+k*240 in original for k in range(-5, 6)) < 5:
                del metal[tick]
                continue
        if tick % unit:
            dense = sum(tick+k*120 in backing for k in range(-3, 4)) >= 6
            baseline = high[i-8:i-3].mean()
            rise = high[i-3:i+6].max()-baseline
            if (hit["lane"] == 6 and min(tick-base, base+unit-tick) <= 120
                    and (base if tick-base <= 120 else base+unit) in metal
                    and rise < .16 and not all(tick+k*240 in original for k in (-1, 1))):
                del metal[tick]
                continue
            if sum(tick+k*bar_ticks in original for k in (-3, -2, -1, 1, 2, 3)) >= 2:
                continue
            if (regular and base in sustained and base+unit in sustained and rise < .2
                    and hit["velocity"] < 72 and not all(
                        tick+n*unit in original for n in (-1, 1))):
                del metal[tick]
            elif dense and tick in backing and (rise < .15 or high[i+6:i+11].mean() < .10):
                del metal[tick]


def ride_attacks(metal, drums, audio, high):
    """Look for fresh excitation of repeated ride partials under a hat."""
    backing = {d["tick"] for d in drums}
    if sum(h["lane"] == 6 for h in metal.values()) < 5:
        return
    window = np.hanning(640).astype("f")
    features = []
    for tick, h in metal.items():
        if h["lane"] not in (3, 6):
            continue
        i = round(h["start"]*100)
        if i < 8 or i+8 >= min(len(high), len(audio)//160):
            continue
        frames = np.lib.stride_tricks.sliding_window_view(audio[(i-8)*160:(i+8)*160], 640)[::160]
        upper = abs(np.fft.rfft(frames*window))[:, 80:310]
        floor = upper[:4].mean(0)
        ring = upper[6:12].mean(0)
        rise = np.maximum(0, ring-floor)
        distinct = np.maximum(0, rise-np.convolve(rise, np.ones(13)/13, "same"))
        level = np.linalg.norm(distinct)
        if level < 1e-5 or ring.max() < 2*ring.mean():
            continue
        short = max(0., high[i-2:i+5].max()-high[i-8:i-3].mean())/level
        features.append((h, distinct/level, short))
    examples = [(v, s) for h, v, s in features if h["lane"] == 6 and h["tick"] not in backing]
    if len(examples) < 5:
        return
    examples = examples[::max(1, (len(examples)+99)//100)]
    signatures = np.stack([v for v, _ in examples])
    treble = np.array([s for _, s in examples])

    for h, v, short in features:
        if h["lane"] != 3:
            continue
        similar = signatures @ v > .65
        if similar.sum() < 3:
            continue
        # Preserve possible pedal doubles if the high attack is too
        # bright for the ride. Only revoice a matching single attack.
        if short <= 2*np.median(treble[similar]):
            h["lane"] = 6


def hat_closures(metal, high):
    """Distinguish short pedal cuts from washes surviving several attacks."""
    hits = sorted(metal.values(), key=lambda h: h["start"])
    cuts = []
    for current in hits:
        if current["lane"] not in (4, 5, 6):
            continue
        i = round(current["start"]*100)
        if i < 10 or i+50 > len(high):
            continue
        floor = np.median(high[i-10:i-3])
        peak = high[i-2:i+6].max()
        ring = np.median(high[i+5:i+14])
        if ring < .1 or ring < 1.5*floor:
            continue
        # Short quiet valleys reveal a pedal cut even inside a roll.
        valleys = np.lib.stride_tricks.sliding_window_view(high[i+10:i+50], 4).mean(1)
        if valleys.min() < .2*ring and ring > .35*peak:
            # Natural decays are gradual. A pedal cut abruptly removes most
            # of the ringing energy within a fraction of a beat.
            quiet = np.flatnonzero(valleys < .2*ring)[0]
            cuts.append((current, i, high[i+quiet:i+quiet+6].mean() > .5*ring))
        elif valleys.min() > .4*ring and ring > .5 and ring > 3*floor:
            current["lane"] = 5

    # Preserve isolated ride decays unless a sharp cutoff or repeated
    # closures in the surrounding two seconds support the change.
    for n, (hit, i, abrupt) in enumerate(cuts):
        nearby = cuts[max(0, n-2):n+3]
        if hit["lane"] == 5 or abrupt or sum(abs(j-i) < 200 for _, j, _ in nearby) >= 3:
            hit["lane"] = 4


def cymbal_edges(metal, clock, high):
    """Locate unvoiced swells and abrupt damping in the original stem."""
    unit = clock["pulseTicks"]
    times = [t for bar in clock["bars"] for t in bar["beats"][:-1]]
    times.append(clock["bars"][-1]["beats"][-1])
    for pulse, at in enumerate(times[:-1]):
        i = round(at*100)
        tick = pulse*unit
        if i < 14 or i+36 >= len(high):
            continue
        if (high[i-14:i-4].max() < .08 and high[i:i+12].max() > .25
                and high[i+10:i+35].mean() > .21):
            if not any(tick+k in metal for k in range(-240, 241, 20)):
                metal[tick] = dict(tick=tick, start=at, lane=5, velocity=67)
    ticks = sorted(metal)
    for n, tick in enumerate(ticks):
        hit = metal[tick]
        if hit["lane"] not in (5, 6):
            continue
        i = round(hit["start"]*100)
        if (i+85 >= len(high) or high[i:i+15].max() < .55
                or (n+1 < len(ticks) and metal[ticks[n+1]]["start"] < hit["start"]+.6)):
            continue
        for j in range(max(20, i+16), i+60):
            if (high[j-20:j-12].mean() > .28 and high[j:j+24].max() < .04):
                hit["chokeMs"] = (j-i-6)*10
                break


def separate_strokes(metal, drums, high, unit):
    """Resolve late peaks around restored pulses and the end of a drum roll."""
    backing = {h["tick"] for h in drums}
    for tick in sorted(metal):
        hit = metal[tick]
        i = round(hit["start"]*100)
        if i < 9 or i+12 >= len(high) or hit["lane"] == 5:
            continue
        rise = high[i-3:i+6].max()-high[i-8:i-3].mean()
        if hit["lane"] == 3:
            if (tick % 240 and all(metal.get(tick+k, {}).get("lane") == 6
                                   for k in (-120, 120))):
                del metal[tick]
            elif (metal.get(tick-120, {}).get("lane") == 5 and rise < .05):
                del metal[tick]
            elif (high[i+6:i+11].mean() < .035 and rise < .18
                  and sum(tick+k*120 in backing for k in range(-4, 5)) >= 6):
                del metal[tick]
        elif hit["lane"] == 6 and tick % unit in (120, unit-120):
            near = tick-120 if tick % unit == 120 else tick+120
            other = metal.get(near)
            if (other and other["lane"] == 6 and (tick not in backing or rise < .07)
                    and near in backing and abs(hit["start"]-other["start"]) < .15
                    and not all(tick+k*240 in metal for k in (-1, 1))):
                del metal[tick]


def identify_metal(metal, drums, audio):
    """Separate ringing cymbals from short hats and drum transients.

    Estimate the local playing surface from attacks away from kick/snare.
    Only revoice observed strokes. Never fill a grid slot from its neighbours.
    """
    if not metal:
        return
    drum_times = np.sort([h["start"] for h in drums])
    ticks = sorted(metal)
    times = np.array([metal[t]["start"] for t in ticks])
    nearest = np.searchsorted(drum_times, times)
    padded = np.r_[-np.inf, drum_times, np.inf]
    masked = np.minimum(times-padded[nearest], padded[nearest+1]-times) < .045
    # A 40 ms FFT resolves persistent partials. Inspect the tail before
    # the next stick, excluding the sharp noise of the initial contact.
    window = np.hanning(640).astype("f")
    features = np.zeros((len(times), 5))
    steady = np.zeros((len(times), 230), dtype="f")
    for i, at in enumerate(times):
        end = at+.22
        if i+1 < len(times):
            end = min(end, times[i+1]-.005)
        data = audio[max(0, round((at-.01)*RATE)):round(end*RATE)]
        if len(data) < 1600:
            continue
        frames = np.lib.stride_tricks.sliding_window_view(data, 640)[::160]
        power = abs(np.fft.rfft(frames*window))**2
        upper = power[:, 80:310]
        tail = np.sqrt(upper[5:]).mean(0)
        # Stable resonances persist across stick strikes. Remove the
        # broad spectral envelope before comparing the resonant peaks.
        partials = np.maximum(0, tail-np.convolve(tail, np.ones(13)/13, "same"))
        steady[i] = partials/max(np.linalg.norm(partials), 1e-7)
        features[i] = (upper[:5].sum(1).max(), upper[5:].sum(1).mean(),
                       tail.max()/max(1e-7, tail.mean()), power[:5, 1:48].sum(1).max(),
                       power[5:, 6:48].sum(1).mean())
    peak, tail, tone, body, ring = features.T
    valid = peak > 1e-9
    isolated = valid & ~masked
    sustained = (tail > .12*peak) & (tail > .14*ring)
    # If all high-frequency peaks follow drum hits, require evidence
    # independent of the head/wires before admitting a metal part.
    if len(times) >= 6 and not isolated.any():
        for i, tick in enumerate(ticks):
            if valid[i] and peak[i] < .05*body[i] and tail[i] < .20*ring[i]:
                del metal[tick]
        return

    # Detect a wash from its envelope, not its absolute level. A single
    # swell decaying through several other attacks is not a run of rides.
    wash = np.zeros(len(times), bool)
    accents = {}
    for i in np.flatnonzero(sustained):
        if i < 2 or i+2 >= len(times) or times[i+2]-times[i] > 1.5 or tail[i] < .22*peak[i]:
            continue
        left = max(0, i-8)
        right = min(len(times), i+9)
        nearby = isolated[left:right]
        if nearby.sum() < 3:
            continue
        baseline = np.median(peak[left:right][nearby])
        # Ignore a loud snare tail in the previous frame.
        prev = tail[max(0, i-3):i]
        if (tail[i] < max(2*baseline, 4*np.min(prev))
                or (tail[i-1] > tail[i]*.75 and sustained[i-1])):
            continue
        if tail[i+1] < .18*tail[i] or tail[i+2] > 1.5*tail[i]:
            continue
        if tail[i] < ring[i] and (masked[i] or tone[i] < 3):
            continue
        accents[i] = 5 if masked[i] and tail[i+1] >= .65*tail[i] else 4
        wash[i] = True
        for j in range(i+1, right):
            if times[j]-times[i] > 1.5 or tail[j] < .03*tail[i]:
                break
            wash[j] = True

    for i, tick in enumerate(ticks):
        if not valid[i]:
            continue
        lo, hi = max(0, i-6), min(len(times), i+7)
        support = isolated[lo:hi] & (abs(times[lo:hi]-times[i]) < 3)
        if support.sum() < 3:
            continue
        local_tail = tail[lo:hi][support]
        local_peak = peak[lo:hi][support]
        voiced = sustained[lo:hi][support]
        spectra = steady[lo:hi][support]
        coherence = spectra @ spectra.T
        np.fill_diagonal(coherence, 0)
        stable = coherence.max(axis=1) > .55
        ride = voiced & stable & (tone[lo:hi][support] >= 3)
        short = local_tail < .15*local_peak
        # Repeated, stable bell resonances can also be heard behind
        # the kick even if the initial low-frequency transient is louder.
        clear = (tone[lo:hi] > 3.5) & (tail[lo:hi] > .05*ring[lo:hi])
        clear &= tail[lo:hi] > .03*peak[lo:hi]
        consistent = (clear.sum() >= len(clear)/2 and not short.any()
                      and np.median(local_tail) < np.median(local_peak)
                      and stable.sum() >= len(stable)/2 and np.median(tone[lo:hi]) > 3.5)
        hit = metal[tick]
        # A crash has a strong, long broadband onset, not merely the
        # previous cymbal's wash under another stick.
        floor = tail[i-1] if i and times[i]-times[i-1] < .6 else 0
        if i in accents:
            hit["lane"] = accents[i]
        elif (sustained[i] and tail[i] > 6*max(floor, np.median(local_peak))
                and tail[i] > ring[i] and (not masked[i] or tail[i] > .22*peak[i])
                and peak[i] > 2*np.median(local_peak) and tone[i] < 6):
            hit["lane"] = 5
        elif (not wash[max(0, i-2):i+3].any() and hit["lane"] != 5
              and (ride.sum() > len(ride)/2 or consistent)
              and (masked[i] or sustained[i])):
            hit["lane"] = 6
        elif (masked[i] and hit["lane"] == 4 and tail[i] < ring[i]
              and (short.sum() > len(short)/2 or tail[i] < .15*ring[i])):
            hit["lane"] = 3
        elif (not masked[i] and sustained[i] and tail[i] > 4*max(floor, np.median(local_tail), np.median(local_peak))
              and np.median(local_tail) < .1*np.median(local_peak)):
            hit["lane"] = 4


def reject_bleed(metal, drums, high, bands):
    """Check suspected closed hats against the same drum played alone."""
    if not metal or not drums:
        return
    # Preserve a stroke between two equally spaced, independently audible
    # cymbals. A weak hit can be masked by the snare on every other beat.
    ticks = sorted(metal)
    backing = {d["tick"] for d in drums}
    protected = {b for a, b, c in zip(ticks, ticks[1:], ticks[2:])
                 if b-a == c-b and a not in backing and c not in backing}
    for kick in (False, True):
        examples = []
        doubles = []
        for drum in drums:
            if (drum["lane"] == 0) != kick:
                continue
            tick = drum["tick"]
            hit = metal.get(tick)
            if tick in protected:
                continue
            if hit and (hit["lane"] != 3 or abs(hit["start"]-drum["start"]) > .04):
                continue
            i = round(drum["start"]*100)
            if i < 7 or i+10 >= min(len(high), bands.shape[1]//2):
                continue
            # Subtract the preceding wash. Compare two independent treble
            # bands against drum energy, preserving extra high stick attacks.
            window = bands[:, 2*i-4:2*i+12]
            body = window[0 if kick else 3].max()
            if body <= 0:
                continue
            ratios = np.array([max(0., high[i-2:i+6].max()-high[i-7:i-3].mean()),
                               max(0., window[4].max()-bands[4, 2*i-14:2*i-6].mean())])/body
            if hit:
                doubles.append((tick, ratios))
            else:
                examples.append(ratios)
        if len(examples) < 6:
            continue
        typical = np.median(examples, axis=0)
        leaks = {tick for tick, ratios in doubles if np.all(ratios <= typical)}
        # Isolated matches may be ghosted hats. Require repeated leakage
        # from the same drum before suppressing any doubles.
        if len(leaks) >= 4:
            for tick in leaks:
                metal.pop(tick, None)


def ghost_strokes(hits, candidates, audio):
    """Reconsider quiet attacks rejected by the pattern vote using the kit itself."""
    loud = [h["start"] for h in hits if h["lane"] == 1 and h["velocity"] >= 75]
    if len(loud) < 5:
        return
    taken = {h["tick"] for h in hits if h["lane"] in (1, 2)}
    times = np.sort([h["start"] for h in hits if h["lane"] in (1, 2)])
    def isolated(at):
        j = times.searchsorted(at)
        return (not j or at-times[j-1] > .05) and (j == len(times) or times[j]-at > .05)

    window = np.hanning(512).astype("f")

    def signature(at):
        # Exclude the kick fundamental and compare body resonances and
        # wire noise separately so the loudest band cannot dominate.
        start = round(at*RATE)
        data = audio[max(0, start-160):start+960]
        if len(data) < 512:
            return np.zeros(39)
        frames = np.lib.stride_tricks.sliding_window_view(data, 512)[::160]
        spectrum = abs(np.fft.rfft(frames*window)).mean(0)
        body = spectrum[5:32]
        wires = spectrum[32:128].reshape(12, 8).mean(1)
        return np.r_[body/max(1e-8, np.linalg.norm(body)),
                     wires/max(1e-8, np.linalg.norm(wires))]

    reference = np.median([signature(t) for t in loud], axis=0)
    if np.linalg.norm(reference[:27]) <= .75 or np.linalg.norm(reference[27:]) <= .8:
        return
    # Compare against other surfaces from this kit, including cymbals.
    others = []
    for family in ((0,), (3, 4, 5, 6)):
        group = [h["start"] for h in hits if h["lane"] in family and isolated(h["start"])]
        if len(group) >= 5:
            others.append(np.median([signature(t) for t in group[::max(1, len(group)//64)]], axis=0))
    layered = {h["tick"] for h in hits if h["lane"] not in (1, 2)}

    def plausible(h):
        profile = signature(h["start"])
        if any(profile @ other >= profile @ reference for other in others):
            return False
        return reference[:27] @ profile[:27] > .75 and reference[27:] @ profile[27:] > .8

    hits[:] = [h for h in hits if h["lane"] != 2 or h["tick"] not in layered or plausible(h)]
    # Avoid extrapolating a quiet playing technique in a passage
    # containing only equally loud backbeats.
    if not any(h["lane"] == 2 and plausible(h) for h in hits):
        return
    for h in candidates:
        if h["tick"] in layered:
            # A stick on a cymbal can light up the wires while the previous
            # snare head still rings. Require a new attack at its resonances.
            start = round(h["start"]*RATE)
            if start < 800 or start+640 > len(audio):
                continue
            frames = np.lib.stride_tricks.sliding_window_view(audio[start-800:start+640], 512)[::160]
            body = abs(np.fft.rfft(frames*window))[:, 5:32] @ reference[:27]
            if body[-3:].max() < 2*body[:3].mean():
                continue
        if h["tick"] not in taken and isolated(h["start"]) and plausible(h):
            hits.append(h)


def replayed_hits(hits, audio, clock):
    """Look for repeated stick waveforms, including overlapping cymbals."""
    by_tick = defaultdict(list)
    for h in hits:
        by_tick[h["tick"]].append(h)
    # Only use original strokes as references. Second differences reduce
    # masking from kick and snare fundamentals in the 40 ms attack.
    refs = [h for h in hits if len(by_tick[h["tick"]]) == 1]
    y = np.diff(audio, n=2)
    width, size = 640, 16384
    for lane in (6, 3):
        group = [h for h in refs if h["lane"] == lane]
        if len(group) < 4:
            continue
        kernels, gains = [], []
        for h in sorted(group, key=lambda h: -h["velocity"])[:12]:
            i = round(h["start"]*RATE)
            a = y[i:i+width]
            level = np.linalg.norm(a)
            if len(a) == width and level > 1e-6:
                kernels.append(a/level)
                gains.append(h["velocity"]/level)
        if not kernels:
            continue
        kernels = np.fft.rfft(np.stack(kernels), size).conj()
        candidates, velocities = [], {}
        for start in range(0, len(y)-width, size-width):
            block = y[start:start+size]
            e = np.r_[0., np.cumsum(block**2, dtype=float)]
            power = np.sqrt(e[width:]-e[:-width])
            scores = np.fft.irfft(np.fft.rfft(block, size)*kernels)[:, :len(power)]
            match = scores.max(0)
            # A ringing partial also correlates at nearby delays. Require
            # an isolated peak with a well-defined attack time.
            # FFT rounding can leave a residual in a completely silent window.
            for j in np.flatnonzero((power > 1e-6) & (match > .5*power) & (match <= 1.001*power)):
                side = match[j-240:j-8] if j >= 240 else match[j+8:j+240]
                if len(side) and match[j] > 1.6*side.max():
                    at = (start+j)/RATE
                    candidates.append((at, lane, float(match[j]/power[j])))
                    gain = gains[scores[:, j].argmax()]
                    velocities[at] = min(127, max(1, round(gain*match[j])))
        existing = sorted(h["start"] for h in hits if h["lane"] == lane)
        times = np.r_[-np.inf, existing, np.inf]
        last = -1
        for h in align(candidates, clock):
            at = h["start"]
            ix = times.searchsorted(at)
            if min(at-times[ix-1], times[ix]-at, at-last) < .05:
                continue
            row = by_tick[h["tick"]]
            if any(x["lane"] == lane for x in row):
                continue
            # One transient shared by two detectors is not a double.
            same = next((x for x in row if x["lane"] >= 3 and abs(x["start"]-at) < .015), None)
            if same:
                if lane == 6 and same["lane"] == 3:
                    same["lane"] = 6
                    last = at
                continue
            h["velocity"] = velocities[at]
            hits.append(h)
            row.append(h)
            last = at


def quiet_heads(hits, bands, clock, audio):
    """Recover ghost notes whose wire noise is masked by cymbal decay."""
    if sum(h["lane"] == 1 for h in hits) < 5:
        return
    low, body, mid = bands[:3]
    scale = np.percentile(body, 99.5)
    if scale < .001:
        return
    times = np.r_[-np.inf, np.sort([h["start"] for h in hits]), np.inf]
    window_fn = np.hanning(640).astype("f")

    def signature(at):
        start = round(at*RATE)
        clip = audio[start:start+960]
        if len(clip) < 640:
            return np.zeros(18)
        frames = np.lib.stride_tricks.sliding_window_view(clip, 640)[::160]
        profile = abs(np.fft.rfft(frames*window_fn))[:, 6:24].mean(0)
        return profile/max(1e-7, np.linalg.norm(profile))

    reference = np.median([signature(h["start"]) for h in hits if h["lane"] == 1], axis=0)
    reference /= max(np.linalg.norm(reference), 1e-7)
    peaks = ((body[1:-1] > body[:-2]) & (body[1:-1] >= body[2:])
             & (body[1:-1] > .003*scale) & (body[1:-1] < .2*scale))
    found = []
    levels = {}
    for i in np.flatnonzero(peaks)+1:
        if i < 10 or i+10 >= len(body):
            continue
        at = i*.005
        ix = times.searchsorted(at)
        if min(at-times[ix-1], times[ix]-at) < .06:
            continue
        # A fresh head resonance must rise above the local decay with
        # midrange contact noise and no dominant kick fundamental.
        window = slice(i-2, i+3)
        level = body[window].max()
        if low[window].max() > level or mid[window].max() < .04*level:
            continue
        body_floor = body[i-10:i-4].mean()
        contact = mid[window].max()
        prior = mid[i-10:i-4].mean()
        if body[i] < 2*body_floor:
            continue
        at -= .01
        if contact < 2*prior:
            if body[i] < 3*body_floor or signature(at) @ reference < .6:
                continue
        strength = float(body[i]/scale)
        found.append((at, 2, .2+strength))
        levels[at] = max(1, round(112*strength**.55))
    taken = {h["tick"] for h in hits if h["lane"] in (1, 2)}
    last = -1
    for h in align(found, clock):
        if h["tick"] not in taken and h["start"]-last > .05:
            last = h["start"]
            hits.append(dict(h, velocity=levels[last]))


def snare_resonances(hits, audio, bands, clock):
    """Recover soft snare attacks from two independent regions of the kit spectrum."""
    low, body, mid, wires, top = bands
    signal = np.sqrt(body*mid)
    if len(signal) < 36:
        return
    scale = np.percentile(signal, 99.5)
    if scale < 1e-5:
        return
    rise = signal-np.roll(signal, 6)
    peaks = np.flatnonzero((rise > scale*.005) & (rise > .45*signal)
                           & (rise >= np.roll(rise, 1)) & (rise > np.roll(rise, -1)))
    # A sustained head can mask a soft stroke. Check the stick and wires
    # for a second onset, still requiring a fresh rise from the head.
    contact = np.sqrt(mid*wires)
    delta = contact-np.roll(contact, 6)
    extra = np.flatnonzero((delta > .005*np.percentile(contact, 99.5)) & (delta > .5*contact)
                           & (delta >= np.roll(delta, 1)) & (delta > np.roll(delta, -1))
                           & (rise > .001*scale) & (rise > .1*signal))
    peaks = np.union1d(peaks, extra)
    peaks = peaks[(peaks >= 15) & (peaks < len(signal)-20)]
    times = (peaks-2)*HOP/RATE

    def nearest(lanes):
        starts = np.r_[-np.inf, sorted(h["start"] for h in hits if h["lane"] in lanes), np.inf]
        ix = starts.searchsorted(times)
        ix -= times-starts[ix-1] <= starts[ix]-times
        return abs(times-starts[ix]), ix

    distance, stroke = nearest((1, 2))
    refs = np.flatnonzero(distance < .025)
    # Keep one reference per stroke, even when the wires peak after the head.
    refs = refs[np.argsort(-rise[peaks[refs]])]
    refs = refs[np.unique(stroke[refs], return_index=True)[1]]
    if len(refs) < 5:
        return
    refs = refs[::max(1, (len(refs)+511)//512)]
    layered = nearest((3, 4, 5, 6))[0] <= .055
    # A ghost should be quieter than this kit's ordinary strokes. Strong
    # transients rejected by the main detector can be fills on other drums.
    quiet = rise[peaks] < .5*np.median(rise[peaks[refs]])
    # A fading kick is not a fresh low attack. Demand the same strong
    # spectral match under its tail as under a simultaneous cymbal.
    low_rise = low[peaks]-np.minimum(low[peaks-6], low[peaks-3])
    masked = layered | (low[peaks] >= body[peaks])
    candidates = np.flatnonzero((distance > .06) & (nearest((0,))[0] > .055)
                                & quiet & (low_rise < body[peaks])
                                & (~layered | (body[peaks] >= .2*top[peaks])))
    if not len(candidates):
        return
    window = np.hanning(640).astype("f")

    def profiles(indices):
        samples = peaks[indices, None]*HOP+np.arange(640)
        # Subtract the pre-attack spectrum before normalizing the head
        # and the upper partials separately. Limit FFT batches on long stems.
        specs = [abs(np.fft.rfft(audio[samples+offset]*window, axis=1))[:, 6:86]
                 for offset in (-960, -320, 0, 320)]
        change = np.maximum(0, np.mean(specs[1:], axis=0)-specs[0])
        for band in (change[:, :14], change[:, 14:]):
            band /= np.maximum(np.linalg.norm(band, axis=1, keepdims=True), 1e-8)
        return change

    reference = np.vstack([profiles(refs[i:i+128]) for i in range(0, len(refs), 128)])
    found = []
    levels = {}
    for i in range(0, len(candidates), 128):
        batch = candidates[i:i+128]
        scores = profiles(batch) @ reference.T
        match = scores > np.where(masked[batch, None], 1.7, 1.5)
        for j in batch[match.sum(axis=1) >= 3]:
            at = float(times[j])
            strength = min(.4, float(rise[peaks[j]]/scale))
            found.append((at, 2, max(.2, strength)))
            levels[at] = max(1, round(112*strength**.55))

    occupied = {h["tick"] for h in hits if h["lane"] < 3}
    last = -1
    for hit in align(found, clock):
        if hit["tick"] not in occupied and hit["start"]-last > .055:
            last = hit["start"]
            hits.append(dict(hit, velocity=levels[last]))
    if last >= 0:
        hits.sort(key=lambda h: (h["tick"], h["lane"]))
        bar = clock["bars"][-1]
        durations(hits, clock["pulseTicks"], bar["tick"]+bar["ticks"])


def score_hits(attacks, clock, high, bands=None, audio=None):
    quiet = []
    original = align(attacks, clock, quiet)
    if high is None:
        return original
    # The extra evidence is for metal only. A new offbeat must not change
    # the subdivision or pattern votes used for the kick and snare.
    hits = [hit for hit in original if hit["lane"] < 3]
    ticks = {hit["start"]: hit["tick"] for hit in hits}
    metal = {}
    for hit in align(review_cymbals(attacks, high, bands, clock), clock):
        if hit["lane"] < 3:
            continue
        tick = ticks.get(hit["start"], hit["tick"])
        if tick not in metal or hit["velocity"] > metal[tick]["velocity"]:
            metal[tick] = dict(hit, tick=tick)
    if bands is not None and audio is not None:
        recover_metal(metal, clock, high, bands)
        cymbal_voices(metal, high, audio)
        soft_subdivisions(metal, clock, high, bands)
        phrase_cymbals(metal, hits, clock, bands)
        review_groove(metal, hits, clock, high, bands)
        separate_strokes(metal, hits, high, clock["pulseTicks"])
        identify_metal(metal, hits, audio)
        reject_bleed(metal, hits, high, bands)
        hat_closures(metal, high)
        ride_attacks(metal, hits, audio, high)
        cymbal_edges(metal, clock, high)
    hits.extend(metal.values())
    if audio is not None:
        ghost_strokes(hits, quiet, audio)
        replayed_hits(hits, audio, clock)
        if bands is not None:
            quiet_heads(hits, bands, clock, audio)
    hits.sort(key=lambda hit: (hit["tick"], hit["lane"]))
    last = clock["bars"][-1]
    return durations(hits, clock["pulseTicks"], last["tick"]+last["ticks"])


def attach(score, audio, stem=None, *, performance=False):
    if audio is None or not score["clock"] or abs(len(audio)-RATE*score["duration"]) > 2:
        return
    bands = envelopes(audio)
    attacks = detect(audio, bands)
    hits = score_hits(attacks, score["clock"], upper_band(stem), bands, audio) if attacks else []
    if not hits:
        return
    if performance:
        from performance_passes import unique_hats, refine_strokes, separate_attacks
        hits = refine_strokes(unique_hats(hits, score["clock"], bands[-1]), score["clock"])
        hits = separate_attacks(hits, score["clock"])
    # Count occupied measures once, including scattered hits and short pickups.
    starts = [bar["tick"] for bar in score["clock"]["bars"]]
    measures = np.searchsorted(starts, [hit["tick"] for hit in hits], side="right")
    if len(np.unique(measures)) > 8:
        score["drums"] = hits
