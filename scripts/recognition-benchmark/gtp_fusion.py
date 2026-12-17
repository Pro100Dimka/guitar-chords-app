"""Offline experiment on paired GTP predictions from time-aligned audio.

Input JSON contains stem and mix lists of [onset seconds, MIDI, end seconds].
No score, tuning or reference times are used for fusion.
"""
import argparse
import json
from pathlib import Path

from stem_gtp import pair_events


def suppress_retrigger(stem, pairs):
    """Test for a decaying note re-triggered with a different new pitch."""
    previous = {}
    output = []
    ordered = sorted(enumerate(stem), key=lambda item: item[1][0])
    for j, (i, note) in enumerate(ordered):
        t, pitch, end = note
        held = previous.get(pitch, -1) >= t-.05
        previous[pitch] = end
        if held and i not in pairs:
            # Require an independently confirmed neighbour. Retain single
            # repeated picks, and repetitions confirmed by both streams.
            if any(k in pairs and other[1] != pitch and abs(other[0]-t) <= .05
                   for k, other in ordered[max(0, j-6):j+7]):
                continue
        output.append(note)
    return output


def variants(stem, mix):
    pairs = pair_events([dict(start=t, midi=m) for t, m, _ in stem], mix)
    used = set(pairs.values())
    common = [n for i, n in enumerate(stem) if i in pairs]
    union = list(stem) + [n for i, n in enumerate(mix) if i not in used]
    # Short transients in the stem alone can be bleed. Retain them when
    # the original mix independently supports the same attack and pitch.
    supported = [n for i, n in enumerate(stem) if i in pairs or n[2]-n[0] >= .05]
    return dict(stem=stem, mix=mix, intersection=common,
                union=sorted(union), supported=supported,
                retrigger=suppress_retrigger(stem, pairs))


def evaluate(truth, candidates):
    hits = set(pair_events(truth, candidates))
    tp = len(hits)
    return hits, (tp, len(candidates)-tp, len(truth)-tp,
                  200*tp/max(1, len(candidates)+len(truth)))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    data = json.loads(args.input.read_bytes())
    result = variants(data['stem'], data['mix'])
    with args.output.open('x', encoding='utf8') as f:
        json.dump(result, f, allow_nan=False)
