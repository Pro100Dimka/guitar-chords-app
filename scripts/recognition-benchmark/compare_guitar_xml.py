"""Offline MusicXML comparison. Never import reference scores into the decoder."""

import argparse
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from fractions import Fraction


def pitch(x, prefix=''):
    return (
        12 * (1 + int(x.findtext(prefix + 'octave')))
        + 'C D EF G A B'.index(x.findtext(prefix + 'step'))
        + int(float(x.findtext(prefix + 'alter', 0)))
    )


def read(path, part=1):
    track = ET.parse(path).findall('part')[part - 1]
    tune = {}
    capo = 0
    diff = Counter()
    notes = []
    divisions = 1
    for bar, m in enumerate(track.findall('measure'), 1):
        cursor = start = Fraction(0)
        for node in m:
            if node.tag == 'attributes':
                divisions = int(node.findtext('divisions', divisions))
                for t in node.iter('staff-tuning'):
                    tune[int(t.attrib['line'])] = pitch(t, 'tuning-')
                capo = int(node.findtext('.//capo', capo))
            duration = Fraction(int(node.findtext('duration', '0')), divisions)
            if node.tag == 'backup':
                cursor -= duration
            if node.tag == 'forward':
                cursor += duration
            if node.tag != 'note':
                continue
            if node.find('chord') is None:
                start = cursor
                cursor += duration
            if node.find('pitch') is None or node.findtext('notehead') == 'x':
                continue
            written = pitch(node.find('pitch'))
            string = node.findtext('.//string')
            fret = node.findtext('.//fret')
            sounding = None
            if string and fret and tune:
                line = len(tune) + 1 - int(string)
                if line in tune:
                    sounding = tune[line] + capo + int(fret)
                    diff[written - sounding] += 1
            if (
                node.find('tie[@type="stop"]') is not None
                or node.find('.//tied[@type="stop"]') is not None
            ):
                continue
            notes.append((bar, start, written, sounding))
    return notes, diff


def group(notes, offsets, sounding=False):
    events = defaultdict(Counter)
    for bar, start, written, actual in notes:
        if offsets and bar not in offsets:
            continue
        key = offsets.get(bar, bar), start
        events[key][actual if sounding and actual is not None else written] += 1
    return events


def compare(a, b):
    """Separate timing, pitch and chord size without counting one error twice.

    At a shared attack, cancel exact pitches including unisons. Each remaining
    pair costs one substitution. Only the surplus on either side changes size.
    This is a minimum edit count, not an inference about which string was hit.
    """
    shared = a.keys() & b.keys()
    hits = sum((a[k] & b[k]).total() for k in shared)
    substitutions = sum(min(a[k].total(), b[k].total()) for k in shared) - hits
    missing_attacks = sum(a[k].total() for k in a.keys() - b.keys())
    extra_attacks = sum(b[k].total() for k in b.keys() - a.keys())
    total = sum(c.total() for c in a.values())
    output = sum(c.total() for c in b.values())
    common = len(shared)
    complete = sum(c.total() > 1 and c == b.get(k) for k, c in a.items())
    return {
        'matches': hits,
        'extra': output - hits,
        'missing': total - hits,
        'precision': round(100 * hits / max(1, output), 2),
        'recall': round(100 * hits / max(1, total), 2),
        'f1': round(200 * hits / max(1, output + total), 2),
        'attacks': common,
        'extra_attacks': len(b) - common,
        'missed_attacks': len(a) - common,
        'notes_on_extra_attacks': extra_attacks,
        'notes_on_missed_attacks': missing_attacks,
        'pitch_substitutions': substitutions,
        'surplus_in_chords': output - hits - extra_attacks - substitutions,
        'shortage_in_chords': total - hits - missing_attacks - substitutions,
        'single_as_chord': sum(a[k].total() == 1 < b[k].total() for k in shared),
        'chord_as_single': sum(b[k].total() == 1 < a[k].total() for k in shared),
        'complete': complete,
        'chords': sum(c.total() > 1 for c in a.values()),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reference')
    parser.add_argument('output')
    parser.add_argument('--part', type=int, default=1)
    parser.add_argument('--use-frets', action='store_true')
    parser.add_argument(
        '--span',
        nargs=3,
        type=int,
        action='append',
        metavar=('REFERENCE', 'OUTPUT', 'COUNT'),
        help='Corresponding measure ordinals starting at one',
    )
    args = parser.parse_args()
    ref, diff = read(args.reference, args.part)
    out, _ = read(args.output, args.part)
    offsets = {}
    for r, o, n in args.span or []:
        if min(r, o, n) < 1:
            parser.error('Invalid span')
        for k in range(n):
            if o + k in offsets or r + k in offsets.values():
                parser.error('Overlapping spans')
            offsets[o + k] = r + k
    a = group(ref, {j: j for j in offsets.values()}, args.use_frets)
    b = group(out, offsets)
    print('Written minus string pitch:', dict(diff))
    print('Excluded output notes:', len(out) - sum(c.total() for c in b.values()))
    print(compare(a, b))
    for bar in sorted({k[0] for k in a.keys() | b.keys()}):
        print(bar, compare(*({k: c for k, c in x.items() if k[0] == bar} for x in (a, b))))


if __name__ == '__main__':
    main()
