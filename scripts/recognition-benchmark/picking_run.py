from bisect import bisect_right
from collections import Counter, defaultdict

from fretboard import hand
from notation import written_bars
from playing_position import placements, plan


def runs(notes, bars):
    batches = defaultdict(list)
    for n in notes:
        batches[bisect_right(bars, n['tick'])].append(n)
    phrase = []
    last = None
    for bar, group in sorted(batches.items()):
        picks = sum(n.get('kind') == 'arpeggio' for n in group)
        ok = picks >= max(3, len(group) * 0.5)
        if phrase and (not ok or bar != last + 1 or group[0]['start'] - phrase[-1]['start'] > 1.5):
            yield phrase
            phrase = []
        if ok:
            phrase.extend(group)
        last = bar
    if phrase:
        yield phrase


def ranges(notes, tuning, capo, bars):
    """Minimise changes of hand position across a continuous picking run."""
    last = []
    groups = defaultdict(list)
    for i, n in enumerate(notes):
        groups[bisect_right(bars, n['tick'])].append(i)
    paths = [(0.0, None, None)]
    for ids in groups.values():
        attacks = defaultdict(list)
        for i in ids:
            attacks[notes[i]['tick']].append(i)
        chords = []
        for tick, group in sorted(attacks.items()):
            last = [i for i in last if notes[i]['tick'] + notes[i]['ticks'] > tick] + group
            chords.append(placements(tuple(sorted(notes[i]['midi'] for i in last)), tuning, capo))
        choices = []
        for low in range(1, 22 - capo):
            required = set()
            cost = 0.0
            for rows in chords:
                fits = [row for row in rows if all(not f or low <= f <= low + 3 for _, f in row)]
                if not fits:
                    break
                for j in range(len(fits[0])):
                    if all(not r[j][1] for r in fits):
                        required.add(tuning[6 - fits[0][j][0]] + capo)
                cost += min(sum(0.02 * f for _, f in row) for row in fits)
            else:
                # A sustained pitch must keep its string across the whole figure.
                local = [notes[i] for i in ids]
                bands = {j: (low, low + 3, required) for j in range(len(local))}
                if not plan(local, tuning, capo, bands=bands, strict=True):
                    continue

                def transition(prev, position=low):
                    return (
                        0 if prev is None or prev == position else 2.0 + 0.42 * abs(prev - position)
                    )

                score, pos, hist = min(paths, key=lambda e: e[0] + transition(e[1]))
                choices.append(
                    (
                        score + transition(pos) + cost / len(chords) + 0.02 * low,
                        low,
                        (hist, ids, (low, low + 3, required)),
                    )
                )
        if choices:
            paths = choices
    bands = {}
    hist = min(paths, key=lambda r: r[0])[2]
    while hist:
        hist, ids, band = hist
        for i in ids:
            bands[i] = band
    return bands


def stabilize(track, bars):
    tuning = tuple(track['setup']['tuning'])
    capo = track['setup']['capo']
    notes = track['notes']
    for phrase in runs(notes, bars):
        if len(phrase) < 8 or any(
            set(n['techniques']) - {'letRing', 'hammerOn?', 'pullOff?'} for n in phrase
        ):
            continue

        trial = []
        for n in phrase:
            v = dict(n)
            # Search on notated sustains. Check real releases separately in realize().
            v['end'] = n['start']
            v['techniques'] = [k for k in n['techniques'] if k not in ('hammerOn?', 'pullOff?')]
            trial.append(v)
        zone = ranges(trial, tuning, capo, bars)
        if not zone:
            continue
        path = plan(trial, tuning, capo, bands=zone, strict=True)
        if not path:
            continue
        if not preserve_links(phrase, path, tuning, capo):
            continue
        proposals = {id(n): slot for n, slot in zip(phrase, path)}
        copy = [dict(n) for n in notes]
        for old, n in zip(notes, copy):
            if id(old) in proposals:
                n['string'], n['fret'] = proposals[id(old)]
        if realize(copy):
            for old, n in zip(notes, copy):
                old.update(n)


def preserve_links(phrase, path, tuning, capo):
    last = {}
    links = []
    for i, n in enumerate(phrase):
        s = n['string']
        if set(n['techniques']) & {'hammerOn?', 'pullOff?'}:
            if s not in last:
                return False
            j = last[s]
            new = path[i][0]
            if new != path[j][0]:
                fret = phrase[j]['midi'] - tuning[6 - new] - capo
                if not 0 <= fret <= 24 - capo or abs(fret - path[i][1]) > 4:
                    return False
                path[j] = (new, fret)
            links.append((j, i))
        last[s] = i
    return all(
        path[j][0] == path[i][0] and not any(slot == path[i][0] for slot, _ in path[j + 1 : i])
        for j, i in links
    )


def realize(notes):
    # Keep the acoustic ridge unchanged. Stop a ringing string only at its next pluck.
    active = {}
    for n in notes:
        s = n['string']
        if s in active:
            old = active[s]
            if old['tick'] + old['ticks'] > n['tick']:
                return False
            if old['end'] > n['start']:
                if old['start'] >= n['start']:
                    return False
                old['end'] = n['start']
                old['physicalSeconds'] = old['end'] - old['start']
        active[s] = n
        shape = tuple(
            active[k]['fret']
            if k in active
            and active[k]['end'] > n['start']
            and 'tapping?' not in active[k]['techniques']
            else -1
            for k in range(6, 0, -1)
        )
        if not hand(shape):
            return False
    return True


def correct_octaves(track, predictions, gaps, bars):
    """Reattack a held lower string only on strong octave consensus."""
    notes = track['notes']
    ticks = Counter(n['tick'] for n in notes)
    onsets = defaultdict(list)
    for t, m, _ in predictions:
        onsets[m].append(t)
    original = defaultdict(list)
    for n in notes:
        original[n['midi']].append(n.copy())
    changes = []
    for i, n in enumerate(notes):
        if (
            n.get('kind') != 'arpeggio'
            or ticks[n['tick']] != 1
            or set(n['techniques']) - {'letRing'}
        ):
            continue
        high = n['midi']
        low = high - 12
        if low < 21 or high > 108:
            continue
        t = n['start']
        j = round(100 * t)
        w = gaps[max(0, j - 5) : j + 6]
        if not len(w) or w[:, low - 21].max() < 0.75 or w[:, high - 21].max() > 0.03:
            continue
        if any(abs(t - u) < 0.065 for u in onsets[high]) or not any(
            abs(t - u) < 0.045 for u in onsets[low]
        ):
            continue
        # An isolated octave leap should not displace a recurring upper voice.
        if any(0 < abs(t - e['start']) < 2.0 for e in original[high]):
            continue
        if sum(0.09 < abs(t - e['start']) < 1.5 for e in original[low]) < 2:
            continue
        held = [a for a in notes[:i] if a['end'] > t and a['midi'] == low]
        if len(held) != 1:
            continue
        prev = held[0]
        if (
            t - prev['start'] < 0.09
            or prev['tick'] >= n['tick']
            or set(prev['techniques']) - {'letRing'}
        ):
            continue
        if any(a['midi'] == low and a['tick'] == n['tick'] for a in notes):
            continue
        # Retrigger the same string. Preserve the previous final release if
        # it extends beyond the new pick. Never cut a following attack.
        end = max(n['end'], prev['end'])
        stop = max(n['tick'] + n['ticks'], prev['tick'] + prev['ticks'])
        if any(
            a['string'] == prev['string'] and (a['start'] < end or a['tick'] < stop)
            for a in notes[i + 1 :]
        ):
            continue
        after = next((a for a in notes[i + 1 :] if a['string'] == n['string']), None)
        if after and set(after['techniques']) - {'letRing'}:
            continue
        prev['end'] = t
        prev['physicalSeconds'] = t - prev['start']
        prev['ticks'] = min(prev['ticks'], n['tick'] - prev['tick'])
        n.update(
            midi=low,
            string=prev['string'],
            fret=prev['fret'],
            end=end,
            physicalSeconds=end - t,
            ticks=stop - n['tick'],
            ridgeEnd=max(end, prev.get('ridgeEnd', end)),
            positions=prev.get('positions', []),
            originalMidi=high,
        )
        changes.append((t, high, low))
    if changes:
        track['bars'] = written_bars(notes, bars)
    return changes
