"""Offline comparison of FreeTune + Klangio + GAPS. No score input."""
from pathlib import Path
import sys

import numpy as np
from scipy.signal import find_peaks

from strum_fusion import review
from score import decode_score
from fretboard import group


def joint_review(frames, events, strums, pitches):
    if pitches.shape != (len(strums), 88):
        raise ValueError('Expected matching 100 Hz pitch and strum timelines')
    if not events:
        return []
    def evidence(e):
        i = round(100*e['start'])
        return float(pitches[max(0, i-6):i+7, e['midi']-21].max(initial=0))

    original = sorted(events, key=lambda n: n['start'])
    events = review(strums, frames, original)
    times = np.array([e['start'] for e in original])
    confidence = np.array([evidence(e) for e in original])
    strokes = strums[:, :2].max(axis=1)
    beats = find_peaks(strokes, height=.3, distance=8)[0]
    reliable = np.r_[0, np.cumsum(confidence >= .4)]

    def covered(t):
        a, b = times.searchsorted([t-2, t+2])
        return b-a >= 5 and reliable[b]-reliable[a] >= .6*(b-a)

    # If both pitch estimators agree, a weak pick can survive a missing strum.
    keep = {id(n) for n in events}
    events.extend(n for n, c in zip(original, confidence) if c >= .5 and id(n) not in keep)
    result = []
    for batch in group(sorted(events, key=lambda n: n['start']), .065):
        best = max(map(evidence, batch))
        for n in batch:
            t = n['start']
            if (covered(t) and evidence(n) < (.25 if best >= .6 else .1) and n['strength'] < .75
                    and not n.get('phaseReset') and not n.get('independentPartials')
                    and (best >= .5 or np.min(abs(beats-100*t), initial=np.inf) > 7)):
                continue
            result.append(n)

    # Anchor missing strings on measured attacks. No MIDI templates, tempo
    # subdivisions or reference chords enter the search.
    by_pitch = {}
    for n in result:
        by_pitch.setdefault(n['midi'], []).append(n['start'])
    batches = group(original, .065)
    starts = np.array([g[0]['start'] for g in batches])
    chords = np.array([len({e['midi'] for e in g}) >= 2 for g in batches])
    for beat in beats:
        t = beat/100
        if not covered(t):
            continue
        a, b = times.searchsorted([t-.07, t+.07])
        # A strum detector also responds to picked notes. Do not turn a
        # monophonic run into chords by promoting the ringing strings.
        near = abs(starts-t) <= 1.5
        strumming = np.count_nonzero(chords & near) >= max(3, near.sum()/2)
        if not strumming and b > a:
            continue
        lo, hi = max(1, beat-6), min(len(pitches)-1, beat+7)
        if hi <= lo:
            continue
        local = pitches[lo:hi, 13:68]
        active = np.flatnonzero(local.max(axis=0) >= .5)
        if not strumming:
            active = [int(local.max(axis=0).argmax())] if local.max() >= .7 else []
        elif b == a and len(active) < 2:
            continue
        for k in active:
            midi = int(k)+34
            j = lo+int(local[:, k].argmax())
            peak = float(pitches[j, midi-21])
            if peak <= pitches[j-1, midi-21] or peak < pitches[j+1, midi-21]:
                continue
            i = int(frames[:, 0].searchsorted(j/100))
            if i < 5 or i+7 >= len(frames):
                continue
            left = i-4
            i = left+int(frames[left:i+4, midi+68].argmax())
            start = float(frames[i, 0])
            if abs(t-start) > .065 or any(abs(start-u) < .1 for u in by_pitch.get(midi, ())):
                continue
            onset = float(frames[i, midi+68])
            ridge = frames[i:i+7, midi-20]
            level = float(ridge.max())
            rise = level-float(frames[max(0,i-6):i, midi-20].min())
            # Three frame intervals span over 30 ms on FreeTune's pitch grid.
            if (onset < .35 or np.count_nonzero(ridge >= .2) < 4 or
                    (rise < .05 and onset < .55)):
                continue
            result.append(dict(start=start, midi=midi, frame=i, rise=rise,
                               onset=onset, level=level, gain=1., recovered=True,
                               strength=.4*peak+.35*onset+.25*level))
            by_pitch.setdefault(midi, []).append(start)
    return sorted(result, key=lambda n: n['start'])


if __name__ == '__main__':
    import json
    source, strums, output, *tracks = sys.argv[1:]
    with np.load(source) as data:
        scores = np.load(strums)
        if len(scores) != len(data['guitars']) or len(tracks) != len(scores):
            raise ValueError('Provide one activation file per guitar')
        def check(i, f, e):
            return joint_review(f, e, scores[i], np.load(tracks[i]))
        result = decode_score(**dict(data), event_review=check)
    Path(output).write_text(json.dumps(result, ensure_ascii=False, allow_nan=False), encoding='utf8')
