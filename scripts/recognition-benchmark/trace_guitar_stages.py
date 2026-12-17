"""Capture intermediate pitch events in one offline decode. No reference input."""
import json
from pathlib import Path
import sys
from contextlib import ExitStack
from unittest.mock import patch

import numpy as np

from chord_spectrum import review_grips
from consensus_review import revise_consensus
from joint_guitar import joint_review
from string_sweep import revise
from stem_gtp import adapt_stem, pair_events
from weak_attacks import recover
import fretboard
import score


def trace_score(data, strums, gaps, confirmation=None, *, chords=None):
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
            events = adapt_stem(events, frames, strums[index], gaps[index], confirmation[index])
            events = recover(data['guitars'][index], data['mix'], frames, events,
                             confirmation[index], strums[index], gaps[index])
            take('adapted', events)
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
    if confirmation is not None:
        revise_consensus(decoded, gaps, confirmation, strums,
                         [snapshots['adapted'][i] for i in range(len(decoded['tracks']))],
                         guitars=data['guitars'], heads=data['heads'], chords=chords)
        for track, row in enumerate(decoded['tracks']):
            take('consensus', row['notes'])
    return snapshots, decoded


def confirm_attacks(events, predictions):
    """Let an independent model protect one matching attack from the octave penalty."""
    pairs = pair_events(events, predictions)
    return [dict(n, innerOctave=True) if i in pairs else n for i, n in enumerate(events)]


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
