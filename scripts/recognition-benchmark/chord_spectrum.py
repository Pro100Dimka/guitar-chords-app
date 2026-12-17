"""Offline chord review using only audio and model activations."""
from functools import lru_cache

import numpy as np
from scipy.optimize import nnls

from joint_guitar import joint_review
from fretboard import RATE, group


@lru_cache(maxsize=64)
def template(midi):
    # Spread the partials by the analysis window's main lobe and a small
    # tuning tolerance. Include weaker high harmonics in the same fit.
    f = 440*2**((midi-69)/12)
    bins = np.arange(1024)*RATE/4096
    harmonics = np.arange(1, 9)
    peaks = f*harmonics
    width = np.hypot(6., peaks*.009)
    bank = np.exp(-.5*((bins[:, None]-peaks)/width)**2)
    return bank @ (harmonics**-.7)


def fit_attack(audio, t, pitches):
    center = round(t*RATE)
    if center < 1600 or center+1600 > len(audio):
        return {}
    blocks = audio[center-1600:center+1600].reshape(2, 1600)
    old, new = abs(np.fft.rfft(blocks*np.hanning(1600), 4096))[:, :1024]
    bank = np.stack([template(m) for m in pitches], axis=1)
    # Estimate the contribution of each candidate after competing partials
    # have been explained. Fit positive changes separately from steady tone.
    levels = nnls(bank, new)[0]
    change = np.maximum(new-old, 0)
    growth = nnls(bank, change)[0]
    # A newly struck upper string can sit exactly on the third partial
    # of a sustained bass. Bound inferred bass growth by the observed
    # change at its own fundamental and octave.
    for i, midi in enumerate(pitches):
        index = 440*2**((midi-69)/12)*4096/RATE
        support = max(float(change[round(index*k)-2:round(index*k)+3].max())*k**.7
                      for k in (1, 2))
        growth[i] = min(growth[i], support)
    scale = max(float(levels.max()), 1e-8)
    return {m: (float(a/scale), float(b/scale)) for m, a, b in zip(pitches, levels, growth)}


def review_grips(audio, frames, strums, pitches, events):
    batches = group(events, .065)
    times = np.array([np.median([e['start'] for e in g]) for g in batches])
    shapes = [{e['midi'] for e in g} for g in batches]
    output = []
    for i, batch in enumerate(batches):
        t = times[i]
        near = np.flatnonzero(abs(times-t) < 1.3)
        # Do not promote individual strings of a spread attack into separate
        # strokes or merge two fast attacks. Leave ambiguous runs intact.
        if ((i and batch[0]['start']-batches[i-1][-1]['start'] < .1) or
                (i+1 < len(batches) and batches[i+1][0]['start']-batch[-1]['start'] < .1)):
            output.extend(batch)
            continue
        j = round(t*100)
        stroke = strums[max(0,j-6):j+7, :2].max(initial=0)
        if (stroke < .3 or sum(len(shapes[k]) >= 2 for k in near) < max(3, len(near)/2)):
            output.extend(batch)
            continue
        scores = pitches[max(0,j-6):j+7].max(axis=0)
        local = [shapes[k] for k in near if k != i and shapes[k] & shapes[i]]
        repeated = {m for s in local for m in s if sum(m in h for h in local) >= 2}
        proposals = {int(m)+34 for m in np.flatnonzero(scores[13:68] >= .45)}
        pool = sorted(shapes[i] | proposals | repeated)
        fit = fit_attack(audio, t, pool)
        if not fit:
            output.extend(batch)
            continue
        strongest = max(batch, key=lambda n: scores[n['midi']-21])
        for e in batch:
            m = e['midi']
            level, growth = fit[m]
            confidence = scores[m-21]
            # A previously held pitch needs evidence of a fresh excitation.
            repeated_tone = i > 0 and times[i]-times[i-1] < .6 and m in shapes[i-1]
            ringing = repeated_tone and growth < .35*level and e['rise'] < .2
            weak = confidence < .75*scores[strongest['midi']-21]
            if (e is not strongest and not e.get('phaseReset') and weak
                    and (ringing or (level < .1 and growth < .08)
                         or (repeated_tone and e['onset'] < .6 and growth < .6*level)
                         or (repeated_tone and confidence < .45 and e['onset'] < .7))):
                continue
            if confidence >= .55 and growth >= .08 and level >= .1 and e['onset'] >= .5:
                e = dict(e, independentPartials=True)
            output.append(e)
        for m in sorted((repeated | proposals)-shapes[i]):
            level, growth = fit[m]
            confidence = float(scores[m-21])
            if (confidence < (.2 if m in repeated else .55) or growth < .06 or level < .08
                    or any(m in shapes[k] and abs(times[k]-t) < .13 for k in near)):
                continue
            lo, hi = frames[:, 0].searchsorted([t-.035, t+.035])
            if lo < 1 or hi <= lo or hi >= len(frames):
                continue
            k = int(lo + frames[lo:hi, m+68].argmax())
            if abs(frames[k, 0]-batch[0]['start']) > .039:
                continue
            onset = float(frames[k, m+68])
            ridge = frames[k:k+7, m-20]
            if onset < .45 or np.count_nonzero(ridge >= .15) < 3:
                continue
            peak = float(ridge.max())
            output.append(dict(midi=m, frame=k, start=float(frames[k, 0]),
                               onset=onset, level=peak, gain=1., recovered=True,
                               rise=peak-float(frames[max(0,k-6):k, m-20].min()),
                               strength=.35*confidence+.35*onset+.3*min(1., growth*3),
                               independentPartials=True))
    return sorted(output, key=lambda n: n['start'])


if __name__ == '__main__':
    import json
    import sys
    from pathlib import Path
    from score import decode_score

    source, strums, output, *tracks = sys.argv[1:]
    with np.load(source) as data:
        inputs = dict(data)
    scores = np.load(strums)
    if len(scores) != len(inputs['guitars']) or len(tracks) != len(scores):
        raise ValueError('Provide one activation file per guitar')

    def check(i, f, e):
        pitches = np.load(tracks[i])
        notes = joint_review(f, e, scores[i], pitches)
        return review_grips(inputs['guitars'][i], f, scores[i], pitches, notes)

    result = decode_score(**inputs, event_review=check)
    Path(output).write_text(json.dumps(result, ensure_ascii=False, allow_nan=False), encoding='utf8')
