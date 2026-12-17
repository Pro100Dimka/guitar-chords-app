"""Capture intermediate pitch events in one offline decode. No reference input."""
import json
from pathlib import Path
import sys
from contextlib import ExitStack
from unittest.mock import patch

import numpy as np

from chord_spectrum import review_grips
from joint_guitar import joint_review
from string_sweep import revise
import fretboard
import score


def trace_score(data, strums, gaps, confirmation=None):
    snapshots = {}
    track = 0

    def take(name, notes):
        snapshots.setdefault(name, {})[track] = [
            [float(n['start']), int(n['midi']), n.get('string'), n.get('fret')]
            for n in notes]

    def watch(module, name, source, before=False):
        original = getattr(module, name)

        def wrapper(*args, **kwargs):
            if before:
                take(name + '_input', source(args))
            out = original(*args, **kwargs)
            if not before:
                take(name, source(out))
            return out
        return patch.object(module, name, wrapper)

    def review(index, frames, events):
        assert track == index
        take('candidates', events)
        events = joint_review(frames, events, strums[index], gaps[index])
        take('joint', events)
        events = review_grips(data['guitars'][index], frames, strums[index], gaps[index], events)
        take('spectrum', events)
        if confirmation is not None:
            events = confirm_attacks(events, confirmation[index])
        return events

    distinct = score.distinct_attacks

    def finish(*args):
        nonlocal track
        notes = distinct(*args)
        take('distinct', notes)
        track += 1
        return notes

    with ExitStack() as stack:
        stack.enter_context(watch(fretboard, 'recurring_picks', lambda args: args[2], True))
        for name in ('verify_attacks', 'coupled_octaves', 'strum_support', 'repeated_grips',
                     'ringing_strokes', 'rescore_strokes', 'review_onsets'):
            stack.enter_context(watch(fretboard, name, lambda out: out))
        stack.enter_context(watch(score, 'choose_positions', lambda out: out[2]))
        stack.enter_context(patch.object(score, 'distinct_attacks', finish))
        original = score.review_phrases
        index = 0

        def phrases(*args):
            nonlocal track, index
            track = index
            index += 1
            return original(*args)
        stack.enter_context(patch.object(score, 'review_phrases', phrases))
        for name in ('review_phrases', 'review_picked_pairs'):
            stack.enter_context(watch(score, name, lambda out: out))
        decoded = score.decode_score(**data, event_review=review)
    for track, row in enumerate(decoded['tracks']):
        take('notation', row['notes'])
    revise(decoded, data, strums, gaps)
    for track, row in enumerate(decoded['tracks']):
        take('sweep', row['notes'])
    return snapshots, decoded


def confirm_attacks(events, predictions):
    """Let an independent model protect one matching attack from the octave penalty."""
    from collections import defaultdict
    from scipy.optimize import linear_sum_assignment

    candidates, onsets = defaultdict(list), defaultdict(list)
    for i, note in enumerate(events):
        candidates[note['midi']].append(i)
    for t, pitch, *_ in predictions:
        onsets[pitch].append(t)
    reviewed = list(events)
    for pitch, indices in candidates.items():
        if pitch not in onsets:
            continue
        ts = np.array([events[i]['start'] for i in indices])
        distance = abs(ts[:, None]-onsets[pitch])
        rows, cols = linear_sum_assignment(np.where(distance <= .05, distance, 1e5))
        for row, col in zip(rows, cols):
            if distance[row, col] <= .05:
                i = indices[row]
                reviewed[i] = dict(events[i], innerOctave=True)
    return reviewed


if __name__ == '__main__':
    audio, scores, output, *paths = sys.argv[1:]
    confirmation = None
    if paths and paths[-1].endswith('.json'):
        confirmation = json.loads(Path(paths.pop()).read_bytes())
    with np.load(audio) as archive:
        stages, decoded = trace_score(dict(archive), np.load(scores), [np.load(p) for p in paths],
                                      confirmation)
    Path(output).write_text(json.dumps(dict(stages=stages, score=decoded), allow_nan=False),
                            encoding='utf8')
