"""Single tactus preview from Beat This activations on the guitar bus."""
import numpy as np
from scipy.special import expit
from scipy.ndimage import gaussian_filter1d, maximum_filter1d
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'stems'))
from pulse import periodicity, HZ


def track(logits):
    if len(logits) < 2 * HZ:
        return np.array([])
    beat = expit(logits[:, 0]) + .2 * expit(logits[:, 1])
    if np.ptp(beat) < .05:
        return np.array([])
    # Follow local periodicity, treating half/double speed as rival metrical levels.
    lags = np.arange(16, 50)
    centers = np.arange(0, len(beat), HZ)
    prior = .36 * np.log2(lags / (HZ * .52))**2
    transition = np.minimum(3., 18 * np.log2(lags[:, None] / lags)**2)
    score = -prior
    parents = []
    for i in centers:
        grid, corr = periodicity(beat[max(0, i-5*HZ):i+5*HZ])
        value = np.interp(lags, grid, corr)
        multiples = np.interp(lags*2, grid, corr, right=0)
        value = np.maximum(value, .8*multiples)
        choices = score[:, None] - transition
        parents.append(choices.argmax(0))
        score = choices.max(0) + value - prior
    j = score.argmax()
    best = []
    for parent in reversed(parents):
        best.append(lags[j])
        j = parent[j]
    period = np.interp(np.arange(len(beat)), centers, best[::-1])
    # A pulse can span an unaccented beat. Never add a subdivision for a loud pick.
    intervals = np.arange(11, 62)
    costs = 35 * np.log(intervals[None, :] / period[:, None])**2
    values = np.zeros(len(beat))
    parent = np.full(len(beat), -1)
    strength = gaussian_filter1d(beat, .8)
    for i in range(len(beat)):
        k = min(i - intervals[0] + 1, len(intervals))
        if k > 0:
            options = values[i-intervals[:k]] - costs[i, :k]
            j = options.argmax()
            parent[i] = i - intervals[j]
            values[i] = options[j]
        values[i] += strength[i] + .06
    last = len(beat) - int(period[-1])
    i = last + values[last:].argmax()
    ticks = []
    while i >= 0:
        ticks.append(i)
        i = parent[i]
    ticks = np.array(ticks[::-1])
    smoothed = gaussian_filter1d(ticks.astype(float), 1.2)
    smoothed[:2], smoothed[-2:] = ticks[:2], ticks[-2:]
    active = maximum_filter1d(beat, 2*HZ+1)[ticks] > .25
    return smoothed[active] / HZ


if __name__ == '__main__':
    import argparse
    from observations import feature_binary, observe, pcm
    from strong_attacks import render

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('guitar', type=Path)
    parser.add_argument('prefix', type=Path)
    args = parser.parse_args()
    ticks = track(observe(feature_binary(), 'beat', pcm(args.guitar)))
    render(args.guitar, args.prefix, [(round(t * 100), True) for t in ticks])
