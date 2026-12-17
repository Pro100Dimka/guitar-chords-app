"""Experimental desktop fusion. Inputs are aligned audio-derived predictions only."""

import itertools

import numpy as np
from fretboard import STANDARD
from joint_roles import collect, positions
from notation import written_bars
from playing_position import arrange
from score import validate
from stereo_roles import detect_windows, response_grid


def peaks(source, times):
    gaps = source['gaps']
    return np.array(
        [gaps[max(0, round(t * 100) - 5) : round(t * 100) + 6].max(0, initial=0) for t in times]
    )


def independent(score, sources):
    """Find melodic phrases without a stereo cue; leave the rhythm staff intact."""
    times, ticks = response_grid(score)
    if len(times) < 2:
        return []
    rhythm = score['tracks'][0]
    occupied = {(n['tick'], n['midi']) for n in rhythm['notes']}
    step = score['clock']['pulseTicks'] // 2
    votes = collect(sources, times)[:, 21:109].astype(bool)
    shared, back, solo = [peaks(s, times) for s in sources]
    support = np.sqrt(shared * solo) * (1 - back.clip(0, 1))
    unique = votes[:, :, 0] & votes[:, :, 2] & ~votes[:, :, 1]
    choices = []
    for i, tick in enumerate(ticks[:-1]):
        if times[i] < 0 or times[i + 1] > score['duration']:
            continue
        idx = np.flatnonzero(unique[i] & (support[i] > 0.35))
        if len(idx) != 1:
            continue
        k = int(idx[0])
        m = k + 21
        if not STANDARD[0] <= m <= STANDARD[-1] + 24 or (tick, m) in occupied:
            continue
        if any((tick + delta, m) in occupied for delta in (-step // 2, step // 2)):
            continue
        choices.append((i, m, float(support[i, k])))
    # Require a sustained sequence against a different, audible backing line.
    chunks = []
    for c in choices:
        if not chunks or c[0] - chunks[-1][-1][0] > 3:
            chunks.append([])
        chunks[-1].append(c)
    accepted = []
    for seq in chunks:
        if len(seq) < 3 or len({m for _, m, _ in seq}) < 2:
            continue
        if sum(bool(votes[j, :, 1].any()) for j, _, _ in seq) < 2:
            continue
        accepted.append(seq)
    if len(accepted) < 2:
        return []
    setup = {'tuning': list(STANDARD), 'capo': 0}
    notes = []
    for seq in accepted:
        for j, m, strength in seq:
            start, end = map(float, times[j : j + 2])
            _, string, fret = min((z for z in positions(setup) if z[0] == m), key=lambda z: z[2])
            notes.append(
                {
                    'midi': m,
                    'string': string,
                    'fret': fret,
                    'start': start,
                    'end': end,
                    'physicalSeconds': end - start,
                    'tick': int(ticks[j]),
                    'ticks': step,
                    'kind': 'single',
                    'strength': strength,
                    'techniques': [],
                }
            )
    return notes


def fuse(score, stereo, lead, sources, *, extra=None):
    """Sources in order: shared, accompaniment, melody. Optional independent guitar extraction."""
    if len(sources) != 3:
        raise ValueError('Three predictions required')
    if not score.get('clock') or len(score['tracks']) not in (1, 2):
        return
    bars = score['clock']['bars']
    if not bars or score['clock']['pulseTicks'] < 2:
        return
    if len(stereo) != len(lead):
        raise ValueError('Unaligned guitar audio')
    if len({len(s['gaps']) for s in sources}) != 1:
        raise ValueError('Unaligned onset predictions')
    if len(score['tracks']) == 1:
        notes = independent(score, sources)
        if not notes:
            return
        track = {
            'notes': notes,
            'setup': {'tuning': list(STANDARD), 'capo': 0},
            'alternatives': [],
            'candidates': [],
        }
        score['tracks'].append(track)
    else:
        # This path is for the monophonic response emitted by stereo_roles.
        notes = score['tracks'][1]['notes']
        if any(
            a['end'] > b['start'] or a['tick'] + a['ticks'] > b['tick']
            for a, b in itertools.pairwise(notes)
        ):
            return
        from phrase_edges import correct
        from repeated_picking import refine_picking
        from roformer_review import recurring, review

        times, ticks = response_grid(score)
        groups = detect_windows(stereo, times)
        if not groups:
            return
        if extra is None:
            recurring(score, groups, times, ticks, sources, set())
            refine_picking(score, stereo, sources)
            correct(score, stereo, stereo.mean(1)[:, None], lead, sources)
        else:
            alternate, audio = extra
            shared, back, solo = sources
            review(
                score,
                stereo,
                shared,
                alternate,
                solo,
                back,
                picking='recurring',
                edge_audio=(audio, lead),
            )
        track = score['tracks'][1]
    arrange(track, [bar['tick'] for bar in bars])
    track['bars'] = written_bars(track['notes'], bars)
    validate(score)
