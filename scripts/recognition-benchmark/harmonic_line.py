"""Follow strings whose odd harmonics dominate a distorted guitar mix."""

import itertools

import numpy as np
from scipy.fft import rfft

KEYS = np.arange(55, 88.25, 0.25)
BINS = 440 * 2 ** ((KEYS - 69) / 12) * 4096 / 16000


def profiles(stereo):
    """Mid/side spectral evidence in overlapping 80 ms windows."""
    x = np.lib.stride_tricks.sliding_window_view(stereo, 1280, axis=0)[::320]
    bins = np.rint(BINS[:, None] * np.arange(1, 7)).astype(int)
    sub = np.rint(BINS[:, None] * np.array([0.5, 1.5, 2.5])).astype(int)
    win = np.hanning(1280).astype("f")
    for i in range(0, len(x), 128):
        if stereo.ndim == 1:
            # The separated lead is mono. Preserve the gain of the former
            # left + right sum without computing two identical spectra.
            left = rfft(x[i : i + 128] * win, 4096)
            mid = abs(left + left)
            side = 0
        else:
            left, right = rfft(x[i : i + 128] * win, 4096).transpose(1, 0, 2)
            mid = abs(left + right)
            side = abs(left - right)
        peak = mid.max(1)
        central = mid * mid / (mid + side + 1e-9)
        # Only the bins used below need the five-bin neighborhood. All are
        # at least two bins from the edges of the spectrum.
        y = np.maximum(central[:, :-4], central[:, 1:-3])
        np.maximum(y, central[:, 2:-2], out=y)
        np.maximum(y, central[:, 3:-1], out=y)
        np.maximum(y, central[:, 4:], out=y)
        h = y[:, bins - 2] / (peak[:, None, None] + 1e-9)
        low = y[:, sub - 2].max(2) / (peak[:, None] + 1e-9)
        # A strong partial separated from the fundamental by a non-octave
        # interval constrains the register even if the pick obscures f0.
        odd = h[:, :, [2, 4]].max(2)
        score = np.sqrt(h).sum(2) + np.sqrt(h[:, :, 0]) + odd - low
        yield np.stack(
            [
                score,
                h[:, :, 0],
                odd,
                (h > 0.08).sum(2),
                low,
                np.broadcast_to(peak[:, None], score.shape),
            ],
            axis=2,
        ).astype("f")


def spans(stereo):
    """Track the strongest harmonic series, allowing slides and changes of string."""
    from scipy.ndimage import median_filter, uniform_filter1d

    if len(stereo) < 1280:
        return []
    data = np.empty((1 + (len(stereo) - 1280) // 320, len(KEYS), 6), dtype="f")
    for block, frames in enumerate(profiles(stereo)):
        data[block * 128 : block * 128 + len(frames)] = frames
    score = uniform_filter1d(data[:, :, 0], 7, axis=0)
    steps = np.rint(KEYS[:, None] - KEYS).astype("f")
    cost = np.minimum(4, abs(steps) * 0.55 + (abs(steps) > 0) * 0.9).astype("f")
    trace = np.empty(score.shape, dtype=np.uint8)
    prev = np.zeros(len(KEYS), dtype="f")
    cols = np.arange(len(KEYS))
    for i, v in enumerate(score):
        choices = prev - cost
        trace[i] = choices.argmax(1)
        prev = v + choices[cols, trace[i]]
        prev -= prev.max()
    idx = np.empty(len(score), int)
    k = prev.argmax()
    for i in range(len(score) - 1, -1, -1):
        idx[i] = k
        k = trace[i, k]
    keys = np.rint(median_filter(KEYS[idx], 5)).astype(int)
    top = data[np.arange(len(idx)), idx]
    good = (
        (top[:, 1] > 0.08)
        & (top[:, 2] > 0.35)
        & (top[:, 3] >= 3)
        & (top[:, 5] > 0.05 * np.percentile(top[:, 5], 85))
    )
    bounds = np.r_[0, np.flatnonzero(np.diff(keys)) + 1, len(keys)]
    events = []
    for a, b in itertools.pairwise(bounds):
        if b - a < 5:
            continue
        p = keys[a]
        m = good[a:b]
        if m.sum() < 3:
            continue
        energy = top[a:b, 5] * np.hypot(top[a:b, 1], top[a:b, 2])
        audible = energy > 0.12 * np.percentile(energy, 90)
        if not audible.any():
            continue
        start = a + int(np.argmax(audible))
        end = b - int(np.argmax(audible[::-1]))
        if end - start < 4:
            continue
        peak = top[a:b, 2]
        events.append(
            (
                round(a * 0.02 + 0.04, 3),
                round(b * 0.02 + 0.04, 3),
                int(p),
                int(m.sum()),
                float(peak.mean()),
                float(top[a:b, 1].mean()),
                float(top[a:b, 4].mean()),
                float(round(start * 0.02 + 0.04, 3)),
                float(round(end * 0.02 + 0.04, 3)),
            )
        )
    return events


def select(events):
    """Require a moving phrase, not a single ringing interval or an octave."""
    groups = []
    for t, e, p, n, odd, fund, sub, start, end in events:
        if odd < 0.45 or sub >= 0.25 or n < 5 or fund < 0.05:
            continue
        if not groups or t - groups[-1][-1][1] > 0.3 or abs(p - groups[-1][-1][2]) > 5:
            groups.append([])
        groups[-1].append((t, e, p, n, odd, fund, sub, start, end))
    return [
        [(n[-2], n[-1], *n[2:7]) for n in g]
        for g in groups
        if len({n[2] for n in g}) >= 3
        and sum(n[3] for n in g) >= 25
        and max(n[1] - n[0] for n in g) >= 0.3
    ]


def masked_phrases(wave, *, links=None):
    """Use a separate lead contour when the chord masks its lower partials."""
    from lead_mask import role_ratios

    groups = []
    strict = []
    anchors = set()
    for _, _, p, n, odd, fund, sub, t, end in spans(wave[:, 1]):
        if odd < 0.35 or n < 5 or fund < 0.05:
            continue
        k = round(t * 16000)
        first = role_ratios(wave[k : k + 1920], [p])[0]
        if first >= 0.68:
            anchors.add(t)
            if (
                not strict
                or t - strict[-1][-1][1] > 0.30
                or abs(p - strict[-1][-1][2]) > 7
            ):
                strict.append([])
            strict[-1].append((t, end, p, n, odd, fund, sub))
        elif links is not None and odd >= 0.45 and end - t >= 0.2:
            # A chord can mask the attack. Check the body of this same
            # pitch, staying inside its measured span even for short notes.
            last = round(end * 16000) - 1920
            votes = [
                role_ratios(wave[j : j + 1920], [p])[0]
                for j in np.linspace(k, last, 5, dtype=int)[1:]
            ]
            support = np.median([first, *votes])
            if support < 0.5:
                continue
            if support >= 0.68:
                anchors.add(t)
        else:
            continue
        if not groups or t - groups[-1][-1][1] > 0.5 or abs(p - groups[-1][-1][2]) > 7:
            groups.append([])
        groups[-1].append((t, end, p, n, odd, fund, sub))
    if links is not None:
        links.extend(_phrases(groups, anchors))
    return _phrases(strict, None)


def _phrases(groups, anchors):
    return [
        g
        for g in groups
        if len({m[2] for m in g}) >= 3
        and (anchors is None or sum(m[0] in anchors for m in g) >= 2)
        and sum(m[3] for m in g) >= 25
        and (
            max(m[1] - m[0] for m in g) >= 0.3
            or (
                anchors is not None
                and len({m[2] for m in g if m[0] in anchors and m[3] >= 8}) >= 3
            )
        )
        and sum(m[4] > 0.45 and m[6] < 0.25 for m in g) >= 2
    ]


def link_attacks(parts, phrases, wave, stereo):
    """Route already transcribed strings using the sustained lead contour."""
    from lead_mask import role_ratios
    from playing_position import placements

    low, high = map(list, parts)
    if not low or not high:
        return parts
    tunings = [(min(40, min(n[2] for n in part)), 45, 50, 55, 59, 64) for part in parts]
    for phrase in phrases:
        start, stop = phrase[0][0], phrase[-1][1]
        if not any(start - 1 <= u <= stop + 1 for u, *_ in high):
            continue
        matches = []
        for t, _, p, *_ in phrase:
            note = min(
                (n for n in low if n[2] == p and abs(n[0] - t) <= 0.1),
                key=lambda n: abs(n[0] - t),
                default=None,
            )
            if note is not None:
                matches.append(note)
        if len({n[2] for n in matches}) < 2:
            continue
        # Confirm an independent lower voice. A mask containing only
        # one guitar can also show a convincing melodic line.
        bottom = min(n[2] for n in matches)
        backing = set()
        for u, _, pitch, _ in low:
            if start - 0.5 <= u <= stop + 0.5 and pitch <= bottom - 7:
                k = round(u * 16000)
                clip = wave[k : k + 1920]
                if np.any(clip[:, 0]) and role_ratios(clip, [pitch])[0] < 0.35:
                    backing.add(u)
                    if len(backing) >= 2:
                        break
        if len(backing) < 2:
            continue
        for note in matches:
            a, end, p, _ = note
            if note not in low or any(abs(u - a) < 0.07 for u, *_ in high):
                continue
            held = {q for u, e, q, _ in high if u < end and e > a}
            rest = tuple(sorted(q for u, _, q, _ in low if u == a and q != p))
            if not placements(tuple(sorted(held | {p})), tunings[1], 0):
                continue
            if rest and not placements(rest, tunings[0], 0):
                continue
            if p in held:
                # A sustained frame prediction can extend through multiple
                # re-picks. Only end it on a fresh rise in the source audio.
                if not any(
                    corroborated(stereo, a + offset, p) for offset in (0, -0.02, 0.02)
                ) or any(q == p and a < u < end for u, _, q, _ in high):
                    continue
                high = [
                    (u, a, q, v) if q == p and u < a < e else (u, e, q, v)
                    for u, e, q, v in high
                ]
            low.remove(note)
            high.append(note)
    return sorted(low), sorted(high)


def corroborated(stereo, t, pitch):
    """Require the original guitar to contain at least two rising partials."""
    k = round(t * 16000)
    clip = stereo[max(0, k - 1280) : k + 1280]
    if len(clip) != 2560:
        return False
    frames = clip.reshape(2, 1280, 2)
    spectrum = abs(rfft(frames * np.hanning(1280)[None, :, None], 4096, axis=1)).max(2)
    freq = 440 * 2 ** ((pitch - 69) / 12)
    bins = np.rint(freq * np.arange(1, 7) * 4096 / 16000).astype(int)
    before, after = spectrum[:, bins[:, None] + np.arange(-3, 4)].max(2)
    floor = max(np.median(spectrum[1]) * 4, spectrum[1].max() * 0.04)
    return np.count_nonzero((after > floor) & (after > 1.3 * before)) >= 2


def complete_line(parts, stereo, wave, displaced=(), *, captured=None, phrases=None):
    """Transfer matching strings first. Add only acoustically verified new attacks."""
    from playing_position import placements

    if not all(parts):
        return parts
    low, high = map(list, parts)
    tuning = (min(40, min(m[2] for m in low)), 45, 50, 55, 59, 64)
    for group in masked_phrases(wave) if phrases is None else phrases:
        start, stop = group[0][0], group[-1][1]
        if any(t < stop and e > start for t, e, *_ in displaced):
            continue
        bottom = min(m[2] for m in group)
        if len({t for t, _, p, _ in low if start <= t < stop and p <= bottom - 7}) < 2:
            continue
        for t, end, p, _, odd, fund, sub in group:
            if any(q == p and a < t + 0.08 and b > t - 0.08 for a, b, q, _ in high):
                continue
            match = min(
                (m for m in low if m[2] == p and m[0] < t + 0.08 and m[1] > t - 0.08),
                key=lambda m: abs(m[0] - t),
                default=None,
            )
            if match:
                a, release, _, velocity = match
                others = tuple(sorted(q for u, _, q, _ in low if a == u and q != p))
                if abs(a - t) > 0.08 or (others and not placements(others, tuning, 0)):
                    continue
                end = max(end, release)
            else:
                if odd < 0.45 or not corroborated(stereo, t, p):
                    continue
                if sub > fund and any(
                    q == p - 12 and abs(u - t) < 0.06 for u, _, q, _ in low
                ):
                    continue
                a, velocity = t, min(0.9, 0.5 + 0.45 * odd)
            if any(0 < abs(u - a) < 0.07 for u, *_ in high):
                continue
            held = {q for u, b, q, _ in high if u <= a < b}
            if p in held or not placements(tuple(sorted(held | {p})), tuning, 0):
                continue
            end = min([end] + [u for u, _, q, _ in low + high if u > a and q == p])
            if end - a < 0.08:
                continue
            if match:
                low.remove(match)
            note = (a, end, int(p), velocity)
            high.append(note)
            if captured is not None:
                captured.append(note)
    return sorted(low), sorted(high)


def recover_line(parts, stereo, displaced=(), *, captured=None, phrases=None):
    """Keep a missing foreground phrase on one staff above an active backing."""
    if not all(parts):
        return parts
    from misplaced_lead import reserve
    from playing_position import placements

    played = sorted(parts[0] + parts[1])
    tuning = (min(40, min(n[2] for n in played)), 45, 50, 55, 59, 64)
    result = parts
    for group in select(spans(stereo)) if phrases is None else phrases:
        start, stop = group[0][0], group[-1][1]
        if any(t < stop + 0.1 and end > start - 0.1 for t, end, *_ in displaced):
            continue
        local = [n for n in played if n[0] < stop + 0.1 and n[1] > start - 0.1]
        bottom = min(n[2] for n in group)
        backing = {t for t, end, p, v in local if p <= bottom - 7 and start <= t < stop}
        if len(backing) < 2:
            continue
        missing = []
        for t, e, p, n, odd, fund, sub in group:
            # Neither an octave of a ringing low string nor a displaced
            # timestamp on an already played pitch is a new attack.
            if any(q == p and u < t + 0.08 and v > t - 0.08 for u, v, q, _ in local):
                continue
            if (
                any(q == p - 12 and abs(u - t) < 0.06 for u, _, q, _ in local)
                and sub > fund
            ):
                continue
            # Keep a later re-pick distinct.
            end = min([e] + [u for u, _, q, _ in local if q == p and t < u < e])
            if end - t >= 0.08:
                missing.append((t, end, p, min(0.9, 0.5 + 0.45 * odd)))
        if len({n[2] for n in missing}) < 2:
            continue
        # Group the original strings of each strum again before testing
        # whether the accompaniment can be played without the soloist.
        shapes = {}
        for t, _, p, _ in result[0]:
            if start - 0.1 <= t <= stop + 0.1:
                shapes.setdefault(t, set()).add(p)
        high = []
        protected = []
        for t, end, p, v in result[1]:
            if start - 0.08 <= t <= stop + 0.08 and p >= bottom:
                protected.append((t, end, p, v))
                continue
            if start <= t <= stop and p < bottom and shapes:
                u = min(shapes, key=lambda x: abs(t - x))
                if (
                    abs(u - t) <= 0.06
                    and p not in shapes[u]
                    and placements(tuple(sorted(shapes[u] | {p})), tuning, 0)
                ):
                    shapes[u].add(p)
                    t = u
            high.append((t, end, p, v))
        low, solo = reserve((result[0], sorted(high)), missing, tuning)
        if captured is not None:
            captured.extend(missing)
        result = (low, sorted(solo + protected))
    return result
