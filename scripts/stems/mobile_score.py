"""Android adapter. PCM and model frames never cross the React Native bridge."""
import json
import os
import struct
from bisect import bisect_left
import numpy as np
from score import decode_score, PPQ


def read_capture(path):
    size = os.path.getsize(path)
    with open(path, 'rb') as src:
        src.seek(-8, 2)
        frames, beats = struct.unpack('<II', src.read(8))
    samples = (size-8)//4 - frames*177 - beats*2
    if size % 4 or samples <= 0 or not frames:
        raise ValueError("Incomplete Android model stream")
    pcm = np.memmap(path, '<i2', 'r', shape=(samples, 2))
    heads = np.memmap(path, '<f4', 'r', offset=samples*4, shape=(frames, 177))
    logits = np.memmap(path, '<f4', 'r', offset=size-8-beats*8, shape=(beats, 2))
    return pcm, heads, logits


def independent(primary, side):
    # Side is spatial evidence, not automatically a second guitar. Reject
    # shared attacks and require overlapping, distinct playing over time.
    times = {}
    for n in primary:
        times.setdefault(n['midi'], []).append(n['start'])
    unique = []
    for n in side:
        seq = times.get(n['midi'], [])
        i = bisect_left(seq, n['start']-.085)
        if i == len(seq) or seq[i] > n['start']+.085:
            unique.append(n)
    active = {int(n['start']) for n in primary}
    overlap = {int(n['start']) for n in unique} & active
    return unique if len(overlap) >= 3 and len(unique) >= max(8, .4*len(side)) else []


def tablature(score):
    clock = score['clock']
    if not clock:
        return None
    num, den = clock['meter']
    scale = 24 / PPQ
    grid = []
    # The shared clock can extrapolate one beat before the file starts.
    # FreeTune requires nonnegative source times and contiguous bars.
    if clock['bars'][0]['beats'][1] <= 0:
        return None
    for bar in clock['bars']:
        beats = [max(0., t) for t in bar['beats']]
        if den == 8:
            beats = [a+(b-a)*j/3 for a,b in zip(beats, beats[1:]) for j in range(3)] + [beats[-1]]
        row = dict(tick=bar['tick']*scale, numerator=num, denominator=den, beats=beats)
        if bar['pickup']:
            row['pickup'] = True
        grid.append(row)
    parts = []
    for track in score['tracks']:
        setup = track['setup']
        notes = []
        for n in track['notes']:
            note = dict(string=6-n['string'], fret=n['fret'], tick=n['tick']*scale,
                        duration=n['ticks']*scale, attackSeconds=n['start'],
                        soundingSeconds=n['end']-n['start'],
                        attackKind='picking' if n['kind']=='simultaneous' else n['kind'])
            if 'letRing' in n['techniques']:
                note['techniques'] = ['letRing']
            notes.append(note)
        if not notes:
            continue
        chords = [dict(tick=(bar['tick']+at)*scale, name=name)
                  for bar, row in zip(clock['bars'], track['bars']) for at,name in row['chords']]
        parts.append(dict(version=3, tempo=clock['bpm'], sourceTempo=clock['bpm'],
                          beatsPerBar=num, beatUnit=den, grid=grid, barCount=len(grid),
                          audioOffset=grid[0]['beats'][0], notes=notes, chords=chords,
                          tuning=[v+setup['capo'] for v in setup['tuning']], capo=setup['capo']))
    if not parts:
        return None
    if len(parts)>1:
        parts[0]['tracks'] = parts[1:]
    return parts[0]


def recognize(path, side_path):
    pcm, frames, beats = read_capture(path)
    if not len(beats):
        return 'null'
    mix = pcm[:, 0].astype('f')/32768
    guitars = [pcm[:, 1].astype('f')/32768]
    heads = [frames]
    if side_path:
        side, side_frames, _ = read_capture(side_path)
        if len(side) == len(pcm):
            guitars.append(side[:, 1].astype('f')/32768)
            heads.append(side_frames)
    score = decode_score(mix, None, None, guitars, beats, heads,
                         select_secondary=independent)
    return json.dumps(tablature(score), allow_nan=False, separators=(',', ':'),
                      default=lambda v: v.item())
