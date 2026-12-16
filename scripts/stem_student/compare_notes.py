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


def compare(left, right, tolerance=.05):
    a, b = groups(left), groups(right)
    reference = sum(map(len, a.values()))
    candidate = sum(map(len, b.values()))
    pairs = []
    for key, notes in a.items():
        other = b[key]
        times = [[n['attackSeconds'] for n in track] for track in (notes, other)]
        pairs.extend((notes[i], other[j]) for i, j in align(*times, tolerance))
    hits = len(pairs)
    bars = [[row['beats'][0] for row in tab['grid']] for tab in (left, right)]

    def error(f):
        return mean(abs(f(x)-f(y)) for x, y in pairs) if pairs else None

    return dict(reference=reference, candidate=candidate, matches=hits,
                missing=reference-hits, extra=candidate-hits,
                precision=hits/candidate if candidate else None, recall=hits/reference if reference else None,
                same_fingering=sum((a['string'], a['fret']) == (b['string'], b['fret']) for a, b in pairs),
                onset_mae_ms=error(lambda n: 1000*n['attackSeconds']),
                end_mae_ms=error(lambda n: 1000*(n['attackSeconds']+n['soundingSeconds'])),
                duration_mae_ticks=error(lambda n: n['duration']),
                bpm=[s['tempo'] for s in (left, right)],
                meter=[[s['beatsPerBar'], s['beatUnit']] for s in (left, right)],
                parts=[1+len(s.get('tracks', [])) for s in (left, right)],
                bars=list(map(len, bars)), matching_bar_starts=len(list(align(*bars, tolerance))),
                tolerance_ms=tolerance*1000)


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('scores', nargs=2, type=Path)
    args = cli.parse_args()
    print(json.dumps(compare(*(json.loads(p.read_text(encoding='utf-8-sig'))['stemScore']
                               for p in args.scores)), indent=2))
