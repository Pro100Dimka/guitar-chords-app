"""Short monophonic phrases on a measured beat grid. No chord or tab input."""
from pathlib import Path
import argparse
import subprocess
import sys
import xml.etree.ElementTree as ET

import numpy as np
from scipy.signal import find_peaks
from scipy.special import expit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'stems'))
from notation import VALUES
from score_xml import HEADER, PPQ, attributes, guitar_sound, tag, write_note
from tabs_preview import render

TUNING = (40, 45, 50, 55, 59, 64)


def mix_clock(path, samples, near):
    """Use the mix only for meter and pulse, on the same timeline as the guitar."""
    from observations import feature_binary, observe, RATE
    data = subprocess.check_output([
        'ffmpeg', '-nostdin', '-v', 'error', '-i', str(path), '-t', str(samples/RATE),
        '-map', '0:a:0', '-ac', '1', '-ar', str(RATE), '-f', 'f32le', '-'])
    mix = np.frombuffer(data, '<f4')
    if len(mix) < samples - RATE//50:
        raise ValueError('Mix must cover the guitar clip from the same starting point')
    return phrase_clock(observe(feature_binary(), 'beat', mix[:samples]), near)


def phrase_clock(logits, near, bars=2):
    """Infer the local pulse count between strong downbeats, using audio only."""
    from guitar_pulse_preview import track
    from pulse import HZ
    ticks = track(logits)
    if len(ticks) < 5:
        raise ValueError('No stable beat')
    period = np.median(np.diff(ticks))
    peaks = find_peaks(expit(logits[:, 1]), height=.5,
                       distance=max(1, round(1.5*period*HZ)))[0]/HZ
    indices = np.argmin(abs(peaks[:, None]-ticks), axis=1)
    anchors = np.unique(indices[abs(ticks[indices]-peaks) < .2*period])
    options = []
    for i in range(len(anchors)-bars):
        group = anchors[i:i+bars+1]
        steps = np.diff(group)
        if not 2 <= steps[0] <= 7 or np.any(steps != steps[0]):
            continue
        times = ticks[group[0]:group[-1]+1]
        if np.ptp(np.diff(times)) > .25*np.median(np.diff(times)):
            continue
        options.append((abs(times[0]-near), int(steps[0]), times))
    if not options:
        raise ValueError('No consistent downbeat spacing for this phrase')
    distance, meter, beats = min(options, key=lambda item: item[0])
    if distance > meter*period:
        raise ValueError('No reliable bar boundaries near requested position')
    return meter, beats


def partials(y, sr):
    size = 1 << max(14, (len(y)-1).bit_length())
    spectrum = abs(np.fft.rfft(y*np.hanning(len(y)), size))
    hz = 440*2**((np.arange(40, 85)-69)/12)
    bins = np.rint(hz[:, None]*np.arange(1, 8)*size/sr).astype(int)
    radius = max(2, round(5*size/sr))
    ix = bins[:, :, None]+np.arange(-radius, radius+1)
    mag = spectrum[ix.clip(0, len(spectrum)-1)].max(2)
    mag[bins >= len(spectrum)] = 0
    return mag


def extract(audio, rate, beats):
    """Quantize to eighths, separating a continuing sound from a fresh pick."""
    edges = np.interp(np.arange(2*len(beats)-1)/2, np.arange(len(beats)), beats)
    cells = [audio[round(a*rate):round(b*rate)] for a, b in zip(edges, edges[1:])]
    frames = [x[len(x)//8:len(x)*7//8] for x in cells]
    p = np.stack([partials(x, rate) for x in frames])
    # Require independent partials to distinguish a pitch from a strong octave.
    f = p[:,:,0]
    overtones = np.sqrt(p[:,:,1]*p[:,:,2])
    sal = np.sqrt(f*(overtones+.04*f))*(1+np.minimum(1, p[:,:,3:].sum(2)/(f+1e-8)))
    reference = np.quantile(sal.max(1), .75)
    if reference < 1e-7:
        return []
    # Attenuate chord tones present throughout the phrase.
    profile = sal/(np.median(sal, axis=0)+.25*reference)
    growth = profile - .8*np.vstack((np.zeros_like(profile[:1]), profile[:-1]))
    notes = []
    for i, row in enumerate(growth):
        # Decide whether something changed before choosing the register.
        # Low chord roots can share partials with a much clearer melody note.
        attack = row.max()
        support = np.sqrt(f[i]/(f[i].max()+1e-8))
        rank = np.maximum(row, 0)*support
        if notes:
            distance = abs(np.arange(len(row))+40-notes[-1][2])
            rank /= 1+.045*np.maximum(0, distance-5)
        pitch = int(rank.argmax())
        # A re-pick can have the same intensity after a short release.
        if i and notes and notes[-1][0]+notes[-1][1] == i:
            last = notes[-1][2]-40
            tail = cells[i-1][-max(1, rate//40):]
            head = cells[i][:max(1, rate//40)]
            if (np.linalg.norm(head) > 2*np.linalg.norm(tail)
                    and last == profile[i].argmax() and profile[i,last] > .6):
                pitch = last
                attack = max(attack, 1.)
                rank[last] = max(rank[last], 1.)
        if attack > .8 and rank[pitch] >= .5 and sal[i,pitch] >= .18*reference:
            notes.append([i, 1, pitch+40])
        elif notes:
            start, length, midi = notes[-1]
            if start+length == i and sal[i,midi-40] >= .20*sal[start,midi-40]:
                notes[-1][1] += 1
    return notes


def positions(notes):
    """Minimize position shifts across the complete phrase. Open strings cost no shift."""
    paths = {(0, 0): (0., [])}
    for _, _, midi in notes:
        options = {}
        for i, base in enumerate(TUNING):
            fret = midi-base
            if not 0 <= fret <= 22:
                continue
            for (old, hand), (cost, path) in paths.items():
                move = abs(fret-hand) if hand and fret else 0
                score = cost+.22*fret+.18*abs(i-old)+max(0, move-3)**2
                key = i, fret or hand
                if key not in options or score < options[key][0]:
                    options[key] = score, path+[(6-i, fret)]
        paths = options
    return min(paths.values())[1]


def vary(notes):
    """Repeat one sustained note, leaving all pitches and the phrase length intact."""
    result = [n.copy() for n in notes]
    i = max(range(len(result)), key=lambda j: (result[j][1], j))
    start, length, midi = result[i]
    if length < 2:
        raise ValueError('No sustained note to divide')
    cut = (length+1)//2
    result[i:i+1] = [[start, cut, midi], [start+cut, length-cut, midi]]
    return result


def save(folder, name, notes, beats, meter):
    unit = PPQ//2
    total = (len(beats)-1)*2
    if not notes or total % (2*meter):
        raise ValueError('Expected complete bars with an audible melody')
    root = ET.Element('score-partwise', version='2.0')
    part = tag(tag(root, 'part-list'), 'score-part', id='P1')
    tag(part, 'part-name', 'Guitar')
    guitar_sound(part, 'G1', 1)
    body = tag(root, 'part', id='P1')
    timeline = [None]*total
    for (start, size, midi), (string, fret) in zip(notes, positions(notes)):
        event = dict(tick=start*unit, ticks=size*unit, midi=midi, string=string, fret=fret)
        timeline[start:start+size] = [event]*size
    for bar in range(0, total, 2*meter):
        measure = tag(body, 'measure', number=str(1+bar//(2*meter)))
        if not bar:
            attributes(measure, dict(tuning=TUNING, capo=0), dict(meter=(meter,4)))
        duration = beats[bar//2+meter]-beats[bar//2]
        tag(measure, 'sound', tempo=str(round(60*meter/duration, 4)))
        j = bar
        while j < bar+2*meter:
            end = j+1
            while end < bar+2*meter and timeline[end] is timeline[j]:
                end += 1
            size = max(n for n in (1,2,3,4,6,8) if n <= end-j)
            write_note(measure, j*unit, size*unit, VALUES[size*unit], 1, timeline[j])
            j += size
    path = folder/(name+'.xml')
    path.write_bytes(HEADER+ET.tostring(root, encoding='utf-8'))
    render(path, path.with_suffix('.mp3'), beat_times=beats-beats[0], beats_per_bar=meter)


if __name__ == '__main__':
    from observations import pcm, RATE
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('guitar', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--mix', type=Path, required=True, help='Original time-aligned recording')
    parser.add_argument('--start', required=True, type=float)
    args = parser.parse_args()
    audio = pcm(args.guitar)
    meter, beats = mix_clock(args.mix, len(audio), args.start)
    notes = extract(audio, RATE, beats)
    print('BPM', round(60/np.mean(np.diff(beats))), 'beats/bar', meter)
    print(beats, notes, positions(notes))
    args.output.mkdir(parents=True)
    save(args.output, 'Melody', notes, beats, meter)
    save(args.output, 'Variation', vary(notes), beats, meter)
