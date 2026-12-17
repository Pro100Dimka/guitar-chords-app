"""Experimental PC score decoder. Requires strum_detector.py output for the same NPZ."""
import argparse
import json
from pathlib import Path
import sys

import numpy as np
from scipy.signal import find_peaks

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'stems'))
from fretboard import group
from score import decode_score


def review(scores, frames, events):
    groups = group(sorted(events, key=lambda e: e['start']), .065)
    if len(groups) < 4:
        return events
    times = np.array([np.mean([n['start'] for n in g]) for g in groups])
    chords = np.array([len(g) >= 2 for g in groups])
    confidence = scores[:, :2].max(axis=1)
    peaks = find_peaks(confidence, height=.3, distance=8)[0]/100
    if len(peaks) < 4:
        return events
    supported = np.array([np.min(abs(times-t)) <= .08 for t in peaks])

    def reliable(t):
        near = abs(peaks-t) < 2
        return (near.sum() >= 4 and supported[near].mean() >= .65 and
                np.count_nonzero(chords & (abs(times-t) < 1.5)) >= 3)

    result = []
    for i, (t, batch) in enumerate(zip(times, groups)):
        # Only veto isolated weak events inside a well tracked chord sequence.
        j = round(t*100)
        if (len(batch) == 1 and 0 < i < len(groups)-1 and reliable(t)
                and not batch[0].get('phaseReset') and not batch[0].get('independentPartials')
                and batch[0]['strength'] < .7
                and confidence[max(0,j-7):j+8].max(initial=0) < .05):
            continue
        result.extend(batch)
    for t in peaks:
        if np.min(abs(times-t)) <= .09 or not reliable(t):
            continue
        i = int(times.searchsorted(t))
        if not 0 < i < len(groups) or times[i]-times[i-1] > .9:
            continue
        # The strum head supplies timing only. Require a new onset and a
        # persistent pitch ridge on a string heard on both sides of the gap.
        common = {n['midi'] for n in groups[i-1]} & {n['midi'] for n in groups[i]}
        lo, hi = frames[:, 0].searchsorted([t-.05, t+.05])
        if lo < 1 or hi >= len(frames) or hi <= lo:
            continue
        for midi in sorted(common):
            j = int(lo + frames[lo:hi, midi+68].argmax())
            onset = float(frames[j, midi+68])
            ridge = frames[j:j+7, midi-20]
            level = float(ridge.max())
            rise = level-float(frames[max(0,j-6):j, midi-20].min())
            start = float(frames[j, 0])
            if (onset < .3 or onset <= frames[j-1, midi+68] or onset < frames[j+1, midi+68]
                    or level < .32 or np.count_nonzero(ridge > .24) < 3
                    or (rise < .06 and onset < .5)
                    or any(n['midi'] == midi and abs(start-n['start']) < .1 for n in result)):
                continue
            result.append(dict(start=start, frame=j, midi=midi, level=level, rise=rise,
                               onset=onset, gain=1., strength=.5*level+.4*onset+.08,
                               recovered=True, strokeRepeat=True))
    return sorted(result, key=lambda n: n['start'])


def decode(source, scores):
    guitars = source['guitars']
    if scores.shape != (len(guitars), (guitars.shape[1]+159)//160, 3):
        raise ValueError('Expected 100 Hz activations for every guitar track')
    return decode_score(**source, event_review=lambda i, f, e: review(scores[i], f, e))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('audio', 'activations', 'output'):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    with np.load(args.audio) as data:
        score = decode(dict(data), np.load(args.activations))
    args.output.write_text(json.dumps(score, ensure_ascii=False, allow_nan=False), encoding='utf8')
