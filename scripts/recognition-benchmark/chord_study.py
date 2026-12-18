"""Desktop second stage: infer harmony on guitar beats and audition playable triads."""
import argparse
from pathlib import Path
import sys
from time import perf_counter
import xml.etree.ElementTree as ET

import numpy as np
from scipy.signal import find_peaks

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'stems'))
from score_xml import HEADER, PPQ, attributes, guitar_sound, tag, write_note

NAMES = 'C C# D D# E F F# G G# A A# B'.split()
TUNING = (40, 45, 50, 55, 59, 64)
TRIADS = {name+suffix: (root, (root+third)%12, (root+7)%12)
          for root, name in enumerate(NAMES) for suffix, third in [('', 4), ('m', 3)]}
OPEN = dict(C='x32010', D='xx0232', Dm='xx0231', E='022100', Em='022000',
            G='320003', A='x02220', Am='x02210')


def grip(name):
    root, third, _ = TRIADS[name]
    if name in OPEN:
        frets = [None if f == 'x' else int(f) for f in OPEN[name]]
    else:
        start, base = min(enumerate((4, 9)), key=lambda pair: (root-pair[1])%12)
        fret = (root-base)%12
        minor = (third-root)%12 == 3
        shape = [0, 2, 2, 1-minor, 0, 0] if not start else [0, 2, 2, 2-minor, 0]
        frets = [None]*start + [fret+f for f in shape]
    return [(6-i, f, TUNING[i]+f) for i, f in enumerate(frets) if f is not None]


def chroma(samples, rate, low, high):
    """Sum local peaks by pitch class. Return energy separately to detect rests."""
    n = 1 << max(15, (len(samples)-1).bit_length())
    mag = np.linalg.norm(np.fft.rfft(samples*np.hanning(len(samples))[:, None], n, axis=0), axis=1)
    bins = find_peaks(mag)[0]
    hz = bins*rate/n
    valid = (hz >= low) & (hz <= high)
    midi = 69+12*np.log2(hz[valid]/440)
    weights = mag[bins[valid]]**1.5 * np.exp(-5*(midi-np.rint(midi))**2)
    row = np.bincount(np.rint(midi).astype(int)%12, weights=weights, minlength=12)
    return row/max(row.sum(), 1e-10), float(np.sqrt(np.mean(samples**2)))


def harmony(guitar, rate, beats, bass=None, voice=None):
    """Compare all major/minor triads on each beat, then decode the whole phrase."""
    tones = np.array(list(TRIADS.values()))
    template = np.eye(12)[tones].sum(1)
    change = .35*(3-template@template.T) + .65*(1-np.eye(len(tones)))
    scores, notes, levels = [], [], []
    for a, b in zip(beats, beats[1:]):
        span = slice(round(a*rate), round(b*rate))
        g, level = chroma(guitar[span], rate, 72, 700)
        low, _ = chroma(guitar[span], rate, 72, 195)
        row = 4*(template@g)+.65*low[tones[:, 0]]
        for audio, bounds, weight in [(bass, (32, 155), 1.), (voice, (90, 650), .45)]:
            if audio is None:
                continue
            support, rms = chroma(audio[span], rate, *bounds)
            # An inversion still supports the chord even when the bass isn't its root.
            row += weight*min(1., rms/max(level, 1e-8))*(template@support)
        scores.append(row)
        notes.append(g)
        levels.append(level)
    if not levels or max(levels) == 0:
        raise ValueError('No audible guitar in this phrase')
    active = np.array(levels) > max(levels)*.03
    # Silence must not contribute a spurious root or keep a previous chord alive.
    for j in np.flatnonzero(~active):
        scores[j] = np.zeros_like(scores[j])
    state = scores[0]
    history = []
    for j, row in enumerate(scores[1:], 1):
        paths = state[:, None]-change*(active[j-1] and active[j])
        history.append(paths.argmax(0))
        state = paths.max(0)+row
    path = [state.argmax()]
    for prev in reversed(history):
        path.append(prev[path[-1]])
    return [list(TRIADS)[i] if ok else None for i, ok in zip(reversed(path), active)], np.array(notes)


def arrange(names, pattern):
    result = []
    for i, name in enumerate(names):
        if name is None:
            result.append([])
            continue
        shape = grip(name)
        if pattern == 'hold':
            result.append(shape if i%4 == 0 or name != names[i-1] else [])
        elif pattern == 'strum':
            result.append(shape)
        else:
            degree = pattern[i%len(pattern)]
            options = [note for note in shape if note[2]%12 == TRIADS[name][degree]]
            result.append([options[0] if degree == 0 else options[-1]])
    return result


def export(folder, title, names, beats, pattern):
    from tabs_preview import render
    root = ET.Element('score-partwise', version='2.0')
    part = tag(tag(root, 'part-list'), 'score-part', id='P1')
    tag(part, 'part-name', 'Guitar')
    guitar_sound(part, 'G1', 1)
    body = tag(root, 'part', id='P1')
    groups = arrange(names, pattern)
    for i in range(0, len(names), 4):
        bar = tag(body, 'measure', number=str(i//4+1))
        if not i:
            attributes(bar, dict(tuning=TUNING, capo=0), dict(meter=(4, 4)))
        end = min(i+4, len(names))
        if end-i < 4:
            bar.set('implicit', 'yes')
        tag(bar, 'sound', tempo=str(round(60*(end-i)/(beats[end]-beats[i]), 3)))
        for j in range(i, end):
            if names[j] is None:
                write_note(bar, j*PPQ, PPQ, '1/4', 1)
                continue
            if not groups[j]:
                continue
            if j == i or names[j] != names[j-1]:
                tag(tag(tag(bar, 'direction'), 'direction-type'), 'words', names[j])
            count = next((k-j for k in range(j+1, end) if groups[k] or names[k] is None), end-j)
            value = {1:'1/4', 2:'1/2', 3:'1/2.', 4:'1/1'}[count]
            for k, (string, fret, midi) in enumerate(groups[j]):
                note = dict(tick=j*PPQ, ticks=count*PPQ, string=string, fret=fret, midi=midi)
                write_note(bar, j*PPQ, count*PPQ, value, 1, note, k>0)
    path = folder/(title+'.xml')
    path.write_bytes(HEADER+ET.tostring(root, encoding='utf-8'))
    render(path, path.with_suffix('.mp3'), beat_times=np.asarray(beats)-beats[0])


def study(folder):
    names = [name for name in ('Em','C','G','D') for _ in range(4)]
    for title, pattern in [('Hold', 'hold'), ('Strum', 'strum'),
                           ('A', [0,1,2,1]), ('B', [0,2,1,2,1,2,0,2])]:
        export(folder, title, names, np.arange(17), pattern)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--guitar', type=Path)
    parser.add_argument('--bass', type=Path)
    parser.add_argument('--voice', type=Path)
    parser.add_argument('--start', type=float, default=0.)
    parser.add_argument('--bars', type=int, choices=range(4,9), default=4)
    parser.add_argument('--whole-clip', action='store_true', help='Use the entire input guitar clip')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    if args.guitar is None:
        study(args.output)
    else:
        import soundfile as sf
        from guitar_pulse_preview import track
        from observations import feature_binary, observe, pcm
        start = perf_counter()
        audio, rate = sf.read(args.guitar, always_2d=True, dtype='float32')
        logits = observe(feature_binary(), 'beat', pcm(args.guitar))
        ticks = track(logits)
        if args.whole_clip:
            duration = len(audio)/rate
            beats = np.r_[0., ticks[(ticks>.05) & (ticks<duration-.05)], duration]
        else:
            first = np.argmin(abs(ticks-args.start))
            beats = ticks[first:first+4*args.bars+1]
        if (not args.whole_clip and len(beats) != 4*args.bars+1) or np.any(np.diff(beats)>1):
            raise ValueError('Insufficient continuous beats')
        tracked = perf_counter()
        def context(path):
            if path is None:
                return None
            y, sr = sf.read(path, frames=len(audio), always_2d=True, dtype='float32')
            if sr != rate or len(y) != len(audio):
                raise ValueError('Expected time-aligned stems at the same sample rate')
            return y
        names, evidence = harmony(audio, rate, beats, context(args.bass), context(args.voice))
        decoded = perf_counter()
        for i in range(0, len(names), 4):
            print(i//4+1, beats[i].round(3), names[i:i+4],
                  np.round(evidence[i:i+4].mean(0), 2))
        export(args.output, 'Picked', names, beats, [0,1,2,1])
        export(args.output, 'Chords', names, beats, 'hold')
        print('seconds: beat %.3f, harmony %.3f, export %.3f' %
              (tracked-start, decoded-tracked, perf_counter()-decoded))
