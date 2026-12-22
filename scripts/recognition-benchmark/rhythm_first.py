"""Estimate stroke and pick times before running any pitch estimator."""
from collections import defaultdict
from functools import partial

import numpy as np
from scipy.ndimage import maximum_filter1d, uniform_filter1d
from scipy.signal import find_peaks

from fretboard import RATE
from notation import written_bars
from score import validate
from weak_attacks import candidate


def plan(decoder, guitars, channels, *, checkpoint):
    import torch
    import strum_detector

    audio, = guitars
    stereo, = channels
    detect = strum_detector.detector(checkpoint, 'cuda' if torch.cuda.is_available() else 'cpu')
    timing = measure(stereo, detect(audio))
    print(f'До распознавания высот: кандидатов щипка {len(timing.picks)}, '
          f'боя {len(timing.strokes)}', flush=True)
    return partial(decoder, rhythm_plan=timing)


def measure(stereo, activation):
    # 100 Hz, same time base as the stroke detector. Work in blocks for long songs.
    n = len(activation)
    hop = RATE // 100
    window = np.hanning(512).astype('f')
    strength = np.zeros((n, 2))
    for k, signal in enumerate((stereo.mean(1), (stereo[:, 0] - stereo[:, 1]) / 2)):
        frames = np.lib.stride_tricks.sliding_window_view(np.pad(signal, 256), 512)[::hop]
        for a in range(0, n, 512):
            b = min(n, a + 512)
            spectra = np.log1p(10 * abs(np.fft.rfft(frames[max(0, a-3):b] * window)))
            floor = maximum_filter1d(spectra[:-3], 3, axis=1)
            rise = np.maximum(spectra[3:, 3:180] - floor[:, 3:180], 0)
            # A narrow transient can coexist with a much wider stroke in the other channel.
            strength[max(3, a):b, k] = np.linalg.norm(rise, axis=1)
    local = uniform_filter1d(strength, 51, axis=0)
    level = strength / (local + .1 * np.quantile(strength, .9, axis=0) + 1e-6)
    stroke = activation[:, :2].max(axis=1)
    hits = find_peaks(np.r_[0, stroke, 0], height=.3, distance=7)[0] - 1
    novelty = level.max(axis=1)
    peaks = find_peaks(novelty, height=1.25, prominence=.55, distance=6)[0]
    # At a simultaneous sweep require a distinct stereo attack or a displaced peak.
    wide = maximum_filter1d(stroke, 7)
    separate = level.max(axis=1) > 1.6 * level.min(axis=1) + .5
    stereo_active = (strength > .1 * strength.max(axis=0) + 1e-6).all(axis=1)
    plucks = peaks[(wide[peaks] < .5) | (separate & stereo_active)[peaks]
                   | (novelty[peaks] >= 2)]
    return Timing(plucks / 100, hits / 100)


def near(times, t, radius):
    i = np.searchsorted(times, t - radius)
    return i < len(times) and times[i] <= t + radius


def pitches(predictions):
    by_note = defaultdict(list)
    for t, midi, end in predictions:
        if end - t >= .04:
            by_note[int(midi)].append(t)
    return {m: np.sort(ts) for m, ts in by_note.items()}


class Timing:
    def __init__(self, picks, strokes):
        self.picks = picks
        self.strokes = strokes

    def assign(self, frames, events, gaps, predictions):
        # Each attack queries the pitch models. An isolated pick can add at most one
        # note. Require independent GTP, GAPS and frame evidence for a new pitch.
        support = pitches(predictions)
        kept = []
        for note in events:
            t, m = note['start'], note['midi']
            j = round(t * 100)
            if (near(self.picks, t, .045) or near(self.strokes, t, .065)
                    or near(support.get(m, ()), t, .05)
                    or gaps[max(0, j-4):j+5, m-21].max(initial=0) >= .35
                    or note.get('phaseReset') or note.get('independentPartials')
                    or note['strength'] >= .75):
                kept.append(note)
        existing = np.sort([n['start'] for n in kept])
        added = []
        for t, sweep in sorted([(t, True) for t in self.strokes] +
                               [(t, False) for t in self.picks]):
            if near(existing, t, .07) or (not sweep and near(self.strokes, t, .065)):
                continue
            batch = []
            j = round(t * 100)
            confidence = gaps[max(0, j-4):j+5].max(axis=0, initial=0)
            for p in np.argsort(-confidence):
                m = int(p) + 21
                if confidence[p] < .65:
                    break
                if not 34 <= m <= 88 or not near(support.get(m, ()), t, .05):
                    continue
                if any(n['midi'] == m and abs(n['start'] - t) < .08 for n in kept + added):
                    continue
                note = candidate(frames, t, m, confidence[p])
                if note:
                    batch.append(note)
                    if not sweep:
                        break
            # A stroke peak with only one candidate may be a picked note.
            if len(batch) >= 2 or near(self.picks, t, .045):
                added.extend(batch[:6])
        print(f'По атакам добавлено {len(added)}, без подтверждения {len(events)-len(kept)}',
              flush=True)
        return sorted(kept + added, key=lambda n: n['start'])

    def review_sections(self, score, gaps, predictions, confirmed):
        # Re-evaluate the picked voice independently for each sustained chord.
        # No interpolation of the previous fingering through a silent section.
        picking, backing = score['tracks']
        groups = defaultdict(set)
        for n in backing['notes']:
            if n.get('rhythmGrip'):
                groups[n['tick']].add(n['midi'] % 12)
        pulse = score['clock']['pulseTicks']
        runs = []
        for t, chord in sorted(groups.items()):
            if not runs or runs[-1][2] != chord or t - runs[-1][1] > 2 * pulse:
                runs.append([t, t, chord])
            else:
                runs[-1][1] = t
        support = pitches(predictions)
        removed = set()
        for i, (lo, last, chord) in enumerate(runs):
            hi = min(last + pulse, runs[i+1][0] if i+1 < len(runs) else last + pulse)
            if last == lo:
                continue
            notes = [n for n in picking['notes'] if lo <= n['tick'] < hi]
            evidence = []
            for n in notes:
                t, m = n['start'], n['midi']
                j = round(t * 100)
                onset = gaps[max(0, j-5):j+6, m-21].max(initial=0)
                direct = near(support.get(m, ()), t, .055)
                distinct = near(self.picks, t, .055)
                if (distinct and (direct or onset >= .25)) or (
                        m % 12 not in chord and direct and onset >= .5):
                    evidence.append(n)
            if not evidence:
                for n in notes:
                    if any(a <= n['tick'] < b for a, b in confirmed):
                        continue
                    if n['midi'] % 12 in chord and near(self.strokes, n['start'], .055):
                        removed.add(id(n))
        if removed and len(removed) < len(picking['notes']):
            notes = [n for n in picking['notes'] if id(n) not in removed]
            revised = dict(picking, notes=notes, bars=written_bars(notes, score['clock']['bars']))
            trial = dict(score, tracks=[revised, backing])
            validate(trial)
            score.update(trial)
            print(f'Без независимых щипков в аккордных фразах: убрано {len(removed)}', flush=True)
