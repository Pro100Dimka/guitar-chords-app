"""Regression against a native reference result. These numbers are not GP accuracy."""
import argparse
from collections import defaultdict
import json
from pathlib import Path
from statistics import mean


def align(left, right, tolerance):
    """One-to-one monotone matching. Maximize hits, then minimize total time error."""
    a, b = len(left), len(right)
    prev = [(0, 0.)]*(b+1)
    moves = [bytearray(b+1) for _ in range(a+1)]
    for i, x in enumerate(left, 1):
        row = [(0, 0.)]
        for j, y in enumerate(right, 1):
            best = max(prev[j], row[-1])
            moves[i][j] = 1 if best == prev[j] else 2
            dt = abs(x-y)
            if dt <= tolerance:
                n, error = prev[j-1]
                if (n+1, error-dt) > best:
                    moves[i][j] = 3
                    best = (n+1, error-dt)
            row.append(best)
        prev = row
    while a and b:
        step = moves[a][b]
        if step == 3:
            yield a-1, b-1
        a -= step != 2
        b -= step != 1


def groups(score):
    result = defaultdict(list)
    for part, track in enumerate([score, *score.get('tracks', [])]):
        for n in track['notes']:
            midi = track['tuning'][n['string']]+n['fret']
            result[part, midi].append(n)
    for notes in result.values():
        notes.sort(key=lambda n: n['attackSeconds'])
    return result


def matched_indices(a, b, tolerance):
    for key, notes in a.items():
        other = b.get(key, ())
        times = [[n['attackSeconds'] for n in track] for track in (notes, other)]
        for i, j in align(*times, tolerance):
            yield (key, i), j


def compare(left, right, tolerance=.05, previous=None):
    a, b = groups(left), groups(right)
    reference = sum(map(len, a.values()))
    candidate = sum(map(len, b.values()))
    mapping = dict(matched_indices(a, b, tolerance))
    pairs = [(a[key][i], b[key][j]) for (key, i), j in mapping.items()]
    changes = {}
    if previous is not None:
        prior = dict(matched_indices(a, groups(previous), tolerance))
        changes = dict(retained=len(prior.keys() & mapping.keys()),
                       lost=len(prior.keys() - mapping.keys()),
                       gained=len(mapping.keys() - prior.keys()))
    hits = len(pairs)
    bars = [[row['beats'][0] for row in tab['grid']] for tab in (left, right)]

    def error(f):
        return mean(abs(f(x)-f(y)) for x, y in pairs) if pairs else None

    return dict(reference=reference, candidate=candidate, matches=hits,
                missing=reference-hits, extra=candidate-hits,
                precision=hits/candidate if candidate else None, recall=hits/reference if reference else None,
                same_fingering=sum((a['string'], a['fret']) == (b['string'], b['fret']) for a, b in pairs),
                same_tick=sum(a['tick'] == b['tick'] for a, b in pairs if 'tick' in a and 'tick' in b),
                same_duration=sum(a['duration'] == b['duration'] for a, b in pairs),
                onset_mae_ms=error(lambda n: 1000*n['attackSeconds']),
                end_mae_ms=error(lambda n: 1000*(n['attackSeconds']+n['soundingSeconds'])),
                duration_mae_ticks=error(lambda n: n['duration']),
                bpm=[s['tempo'] for s in (left, right)],
                meter=[[s['beatsPerBar'], s['beatUnit']] for s in (left, right)],
                parts=[1+len(s.get('tracks', [])) for s in (left, right)],
                bars=list(map(len, bars)), matching_bar_starts=len(list(align(*bars, tolerance))),
                tolerance_ms=tolerance*1000, **changes)


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('scores', nargs=2, type=Path)
    cli.add_argument('--previous', type=Path, help='Track retained reference events across revisions')
    args = cli.parse_args()

    def read(path):
        return json.loads(path.read_text(encoding='utf-8-sig'))['stemScore']

    print(json.dumps(compare(*map(read, args.scores),
                             previous=read(args.previous) if args.previous else None), indent=2))
