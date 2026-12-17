"""Compare recurring phrases within one guitar part, before notation."""
from collections import Counter

import numpy as np

from fretboard import PICK_WINDOW, RATE, fits_sustain, group, partials, release


def cross_partials(guitars, tracks):
    """Detect a split harmonic series, never reject a fixed octave duet."""
    if len(tracks) < 2:
        return
    rejected = set()
    for x, track in zip(guitars, tracks):
        notes = track["notes"]
        for y, other in zip(guitars, tracks):
            if other is track:
                continue
            lows = other["notes"]
            links = []
            cursor = 0
            for i, high in enumerate(notes):
                t = high["start"]
                while cursor < len(lows) and lows[cursor]["start"] < t-.035:
                    cursor += 1
                for j in range(cursor, len(lows)):
                    low = lows[j]
                    if low["start"] > t+.035:
                        break
                    interval = high["midi"]-low["midi"]
                    if interval in (12, 19, 24, 28, 31):
                        links.append((i, interval, low))
            for k, (i, interval, low) in enumerate(links):
                high = notes[i]
                t = high["start"]
                # Require multiple different partials following the other
                # guitar. A single interval or one coincidence is ambiguous.
                near = [(idx, gap) for idx,gap,_ in links[max(0,k-12):k+13]
                        if abs(notes[idx]["start"]-t) < 2.]
                if len({idx for idx,_ in near}) < 3 or len({gap for _,gap in near}) < 2:
                    continue
                if interval == 12 and not any(
                        l is low and gap != 12 for _,gap,l in links[max(0,k-6):k+7]):
                    continue
                if high.get("phaseReset") or high["end"] > low["end"]+.12:
                    continue
                upper = partials(x, high["midi"], t)
                lower = partials(y, low["midi"], low["start"])
                if (upper[0] > 0 and upper[1:].max() < .25*upper[0]
                        and lower[0] > .25*upper[0]):
                    rejected.add(id(high))
    for track in tracks:
        track["notes"] = [n for n in track["notes"] if id(n) not in rejected]


def attack_profile(audio, start):
    """Normalized spectral increase, independent of the absolute recording level."""
    k = round(start*RATE)
    if k < 1600 or k+1600 > len(audio):
        return np.zeros(240)
    before, after = abs(np.fft.rfft(audio[k-1600:k+1600].reshape(2, -1)*PICK_WINDOW))
    change = np.maximum(0, after[:240]-before[:240])
    return change/max(1e-8, np.linalg.norm(change))


def pattern_pick(audio, attacks, i, step, profiles):
    """Resolve competing ridges within an otherwise regular picking run."""
    batch = attacks[i]
    t = batch[0]["start"]
    if batch[-1]["start"]-t > .04:
        return batch
    # Find individual strokes in the local figure, including missed beats.
    slots = {}
    for g in attacks[max(0,i-10):i+11]:
        offset = (g[0]["start"]-t)/step
        if abs(offset-round(offset)) < .28:
            slots[round(offset)] = {n["midi"] for n in g}
    def similarity(n):
        exemplars = [j for j in range(max(0,i-48), min(len(attacks),i+49))
                     if len(attacks[j]) == 1 and attacks[j][0]["midi"] == n["midi"]]
        if not exemplars:
            return 0.
        return max(float(profiles(i) @ profiles(j)) for j in exemplars)

    matches = {n["midi"]: similarity(n) for n in batch}

    def evidence(n):
        m = n["midi"]
        # A neighboring pluck of this same pitch can leak through the
        # detector's onset window. Compare the phase of the repeating figure.
        repeats = max(sum(slots.get(k*period) == {m} for k in (-2,-1,1,2))
                      for period in range(2,6))
        adjacent = sum(m in slots.get(k, ()) for k in (-1,1))
        return (n["strength"]+.35*n.get("rise", 0.)+.045*repeats-.08*adjacent
                +.5*matches[m])
    first = max(batch, key=evidence)
    energy = partials(audio, first["midi"], first["start"]).sum()
    if energy <= 0:
        return batch
    kept = []
    for n in batch:
        if n is first or n.get("phaseReset") or n.get("partialAttack"):
            kept.append(n)
            continue
        m = n["midi"]
        shared = sum(first["midi"] in g and m in g for k,g in slots.items() if k)
        if (shared >= 2 or evidence(first)-evidence(n) < .10
                or matches[m] > .7 or matches[m] > matches[first["midi"]]+.1):
            kept.append(n)
            continue
        growth = partials(audio, m, n["start"])
        harmonics = 2**((m-first["midi"])/12)*np.arange(1,6)
        independent = abs(harmonics-np.maximum(1,np.rint(harmonics))) > .08
        support = growth[independent].sum()
        if (support >= .65*energy or n.get("rise", 0.) >= .4 or
                (n["onset"] >= .8 and support >= .3*energy) or
                (not independent.any() and growth[1:].max() >= .2*growth[0])):
            kept.append(n)
    return kept


def reject_transients(audio, attacks):
    """Check weak short ridges against local spacing and tonal growth."""
    kept = []
    for i, batch in enumerate(attacks):
        near = attacks[max(0,i-4):i+5]
        for n in batch:
            if any(n.get(k) for k in ("phaseReset", "partialAttack", "gripRepeat", "innerOctave")):
                kept.append(n)
                continue
            duration = n["end"]-n["start"]
            if (duration < .1 and n["strength"] < .7 and len(near) >= 5
                    and not any(e["midi"] == n["midi"] and 0 < e["start"]-n["start"] < .15
                                for g in near for e in g)):
                step = np.median(np.diff([g[0]["start"] for g in near]))
                pos = round(n["start"]*RATE)
                if duration < .55*step and 1600 <= pos <= len(audio)-1600:
                    growth = partials(audio, n["midi"], n["start"])
                    peak = abs(np.fft.rfft(audio[pos:pos+1600]*PICK_WINDOW)).max()
                    if peak > 0 and growth[0] < .2*peak and growth.sum() < .45*peak:
                        continue
            kept.append(n)
    return kept


def review_picked_pairs(audio, notes, frames=None):
    """Check isolated double detections against the surrounding picking pattern."""
    attacks = group(notes, .075)
    kept, extra = [], []
    cache = {}

    def profiles(i):
        if i not in cache:
            cache[i] = attack_profile(audio, attacks[i][0]["start"])
        return cache[i]

    for i, pair in enumerate(attacks):
        if (frames is not None and 4 <= i < len(attacks)-5 and
                attacks[i+1][0]["start"]-pair[0]["start"] > .2):
            neighbors = attacks[i-4:i+6]
            gaps = np.diff([g[0]["start"] for g in neighbors])
            step = np.median(gaps)
            if (.1 < step < .5 and abs(gaps[4]-2*step) < .25*step
                    and sum(len(g) == 1 for g in neighbors) >= 7
                    and np.count_nonzero(abs(gaps-step) < .22*step) >= 7):
                center = pair[0]["start"]+.5*gaps[4]
                left, right = np.searchsorted(frames[:,0], [center-.25*step, center+.25*step])
                refs = [g[0] for g in attacks[max(i-12,0):i+14] if len(g)==1]
                choices = []
                for pitch,count in Counter(n["midi"] for n in refs).items():
                    if count < 2:
                        continue
                    same = [n for n in refs if n["midi"] == pitch]
                    e = supported_pick(audio, frames, pitch, left, right, same)
                    if e is not None and fits_sustain(e, notes, extra):
                        choices.append(e)
                if len(choices) == 1:
                    extra.append(choices[0])
        if len(pair) == 1 or len(pair) > 3:
            kept.extend(pair)
            continue
        near = attacks[max(0, i-5):i+6]
        singles = Counter(g[0]["midi"] for g in near if len(g) == 1)
        if len(near) >= 7 and sum(singles.values()) >= .5*len(near):
            gaps = np.diff([g[0]["start"] for g in near])
            step = np.median(gaps)
            if .1 < step < .5 and np.mean(abs(gaps-step) < .25*step) >= .75:
                pair = pattern_pick(audio, attacks, i, step, profiles)
        if len(pair) != 2 or pair[1]["start"]-pair[0]["start"] > .025:
            kept.extend(pair)
            continue
        if len(near) < 7 or sum(singles.values()) < .65*len(near):
            kept.extend(pair)
            continue
        gaps = np.diff([g[0]["start"] for g in near])
        step = np.median(gaps)
        if not .1 < step < .5 or np.mean(abs(gaps-step) < .25*step) < .65:
            kept.extend(pair)
            continue
        # A real second string can be quiet. Do not use its absolute volume
        # or an octave interval alone as grounds for deleting it.
        a, b = sorted(pair, key=lambda n: -singles[n["midi"]])
        if (not singles[a["midi"]] or singles[b["midi"]] or b.get("phaseReset")
                or b.get("recovered") or b.get("gripRepeat") or b.get("partialAttack")):
            kept.extend(pair)
            continue
        growth = partials(audio, b["midi"], b["start"])
        primary = partials(audio, a["midi"], a["start"])
        multiple = {12: 2, 19: 3, 24: 4, 28: 5}.get(b["midi"]-a["midi"])
        if (multiple and growth[0] > 0 and growth[1:].max() < .2*growth[0]
                and primary[multiple-1] >= .75*growth[0]
                and b["end"] <= a["end"]+step):
            kept.append(a)
        elif (b["strength"] < a["strength"]-.1 and b["end"]-b["start"] < .5*step
              and growth.sum() < .08*primary.sum() and growth[0] < .02*primary.sum()
              and b["rise"] < .25):
            kept.append(a)
        else:
            kept.extend(pair)
    result = sorted(kept+extra, key=lambda n: n["start"]) if extra else kept
    return reject_transients(audio, group(result, .075))


def neighbors(features):
    """Match attack neighborhoods, excluding the overlapping windows."""
    norm = np.linalg.norm(features, axis=1, keepdims=True)
    padded = np.pad(features/np.maximum(.07, norm), ((6, 6), (0, 0)))
    context = np.lib.stride_tricks.sliding_window_view(padded, 13, axis=0)
    context = np.ascontiguousarray(context.reshape(len(features), -1))
    scales = np.maximum(1, np.linalg.norm(context, axis=1, keepdims=True))
    context /= scales
    # Bound memory on long recordings. Keep at most six other occurrences.
    for start in range(0, len(context), 128):
        size = min(128, len(context)-start)
        # Adjacent 13-slot windows share 12 dot products along the diagonal.
        # Reuse them, retaining only one block of the song's similarity matrix.
        dots = padded[start:start+size+12] @ padded.T
        block = dots[:size, :len(context)].copy()
        for k in range(1, 13):
            block += dots[k:k+size, k:k+len(context)]
        block /= scales[start:start+size] * scales.T
        for i, row in enumerate(block, start):
            row[max(0,i-12):i+13] = 0
            # Resolve near ties and threshold cases using the original layout.
            if len(row) > 6:
                best = np.sort(np.partition(row, -7)[-7:])
                if best[-4] < .55-1e-4:
                    continue
                if np.any(abs(best-.55) < 1e-4) or np.any(np.diff(best[best > .55]) < 1e-4):
                    row = context[i] @ context.T
                    row[max(0,i-12):i+13] = 0
            top = np.argpartition(row, -6)[-6:]
            top = top[row[top] > .55]
            if len(top) >= 4:
                yield i, sorted(top, key=lambda j: (-row[j], j))


def supported_pick(audio, frames, pitch, first, stop, refs):
    """A repeat can nominate a pitch, but the current pick must support it."""
    onset = frames[first:stop, pitch+68]
    if not len(onset) or onset.max() < .32:
        return None
    j = int(first+onset.argmax())
    if not j or j+7 >= len(frames) or frames[j-1:j+2, pitch+68].max() > onset.max():
        return None
    start = float(frames[j, 0])
    level = float(frames[j:j+7, pitch-20].max())
    pos = round(start*RATE)
    if level < .22 or pos < 1600 or pos+1600 > len(audio):
        return None
    p = partials(audio, pitch, start)
    peak = abs(np.fft.rfft(audio[pos:pos+1600]*PICK_WINDOW)).max()
    if peak <= 0 or p.max() < .15*peak:
        return None
    templates = np.array([partials(audio, pitch, r["start"]) for r in refs])
    match = (templates @ p)/(np.linalg.norm(templates, axis=1)*np.linalg.norm(p)+1e-8)
    strings = Counter(r["string"] for r, ok in zip(refs, match > .75) if ok)
    if not strings or max(strings.values()) < 2:
        return None
    string = strings.most_common(1)[0][0]
    source = next(r for r in refs if r["string"] == string)
    e = dict(start=start, frame=j, midi=pitch, level=level, onset=float(onset.max()),
             strength=.53*level+.34*float(onset.max()), gain=1., techniques=[],
             rise=level-float(frames[max(0,j-6):j,pitch-20].min()),
             string=string, fret=source["fret"], positions=source["positions"],
             phraseMatches=strings[string], recovered=True)
    e["ridgeEnd"] = e["end"] = release(frames, e)
    return e


def review_phrases(audio, frames, notes, grid):
    if not grid or len(notes) < 48:
        return notes
    bars = grid["bars"]
    beats = [t for b in bars for t in b["beats"][:-1]]+[bars[-1]["beats"][-1]]
    # Analysis windows only. Retain the detected times, including offbeats.
    count = (len(beats)-1)*4
    if count < 64:
        return notes
    centers = np.interp(np.arange(count)/4, np.arange(len(beats)), beats)
    width = np.minimum(.08, np.diff(np.append(centers, beats[-1]))*.5)
    left = np.searchsorted(frames[:,0], centers-width)
    right = np.searchsorted(frames[:,0], centers+width)
    features = np.zeros((count, 55), dtype=np.float32)
    for i, (first, stop) in enumerate(zip(left, right)):
        if first < stop:
            onset = frames[first:stop,102:157].max(0)
            level = frames[first:stop,14:69].max(0)
            features[i] = np.maximum(0, onset-.32)*np.maximum(0, level-.16)
    slots = [{} for _ in range(count)]
    indices = np.rint(np.interp([e["start"] for e in notes], beats, np.arange(len(beats)))*4)
    for e, i in zip(notes, indices.astype(int)):
        if i < count and abs(centers[i]-e["start"]) < .095:
            slots[i][e["midi"]] = e
    removed, added = set(), []
    for i, peers in neighbors(features):
        votes = Counter(m for j in peers for m in slots[j])
        common = {m for m,n in votes.items() if n >= len(peers)-1}
        current = slots[i]
        # Avoid simplifying chordal sections and protect independent attacks.
        local = slots[max(0,i-8):i+9]
        if (sum(e["onset"] >= .8 for e in current.values()) < 2 and
                sum(len(g)>1 for g in local) <= .35*len(local) and
                any(m in common and e["strength"] > .65 for m,e in current.items())):
            for m,e in current.items():
                if (not votes[m] and e["strength"] < .7 and e["rise"] < .33 and
                        not e.get("recovered") and not e.get("phaseReset")):
                    removed.add((e["frame"],m))
        for pitch in sorted(common-current.keys()):
            refs = [slots[j][pitch] for j in peers if pitch in slots[j]]
            e = supported_pick(audio, frames, pitch, left[i], right[i], refs)
            if not e or any(n["midi"] == pitch and abs(n["start"]-e["start"]) < .14
                            for part in (notes, added) for n in part):
                continue
            if fits_sustain(e, notes, added):
                added.append(e)
    kept = [e for e in notes if (e["frame"],e["midi"]) not in removed]
    return sorted(kept+added, key=lambda e: e["start"])
