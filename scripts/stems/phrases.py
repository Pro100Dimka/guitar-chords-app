"""Compare recurring phrases within one guitar part, before notation."""
from collections import Counter

import numpy as np

from fretboard import PICK_WINDOW, RATE, fits_sustain, partials, release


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
