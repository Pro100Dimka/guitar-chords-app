"""Play chord strokes as a stable grip and keep independent lines separate."""

import operator
from functools import lru_cache, reduce
from itertools import groupby, pairwise, product

import numpy as np
from fretboard import STANDARD, hand
from playable_preview import Attack, plan, sustain, verify
from tonal_context import CHORDS, LABELS, ROOTS


@lru_cache(maxsize=512)
def shapes(index, tuning):
    """Generate contiguous playable voicings. No song-specific chord shapes."""
    allowed = set(np.flatnonzero(CHORDS[index]))
    root = ROOTS[index]
    rows = []
    for first in range(4):
        options = [
            [f for f in range(13) if (base + f) % 12 in allowed]
            for base in tuning[first:]
        ]
        for count in range(3, len(options) + 1):
            for fs in product(*options[:count]):
                midi = tuple(tuning[first + j] + f for j, f in enumerate(fs))
                if any(a >= b for a, b in pairwise(midi)):
                    continue
                if len(allowed) == 2 and midi != (midi[0], midi[0] + 7, midi[0] + 12):
                    continue
                if midi[0] % 12 != root or {p % 12 for p in midi} != allowed:
                    continue
                shape = (-1,) * first + fs + (-1,) * (6 - first - count)
                playable = hand(shape)
                if not playable:
                    continue
                low = min((f for f in fs if f), default=0)
                span = max(fs) - low
                if span > 3:
                    continue
                cost = (
                    0.10 * low
                    + 0.20 * span
                    + 0.16 * max(fs) * (0 in fs)
                    + 0.15 * playable[0]
                    + 0.04 * len(playable[1])
                    - 0.09 * fs.count(0)
                )
                rows.append((cost, shape, midi))
    return sorted(rows)


def shared_plucks(block, others, layers):
    """Two spatial views can carry the same moving single-note line."""
    if len(block) < 3 or not others:
        return False
    matched = []
    broad = 0
    for g, src, j in block:
        v = layers[src]["score"][j]
        key = int(v.argmax())
        active = v >= max(0.13, 0.47 * v[key])
        if active.sum() >= 3:
            broad += 1
            continue
        for a, channel, k in others:
            if channel == src or abs(a.time - g.time) > 0.05:
                continue
            w = layers[channel]["score"][k]
            if w[key] >= max(0.13, 0.65 * w.max()) and (w >= 0.47 * w.max()).sum() == 1:
                matched.append(key)
                break
    return (
        broad * 3 < len(block)
        and len(matched) >= 0.6 * len(block)
        and len(set(matched)) >= 2
    )


def phrase_sequence(evidence):
    """Find contiguous technique spans. Empty bars break a run.
    Evidence is signed log preference for strumming vs picking, or None.
    A strong contrasting bar can outweigh both transitions.
    """
    result = []
    start = 0
    while start < len(evidence):
        if evidence[start] is None:
            result.append("rest")
            start += 1
            continue
        state = np.zeros(2)
        trace = []
        end = start
        while end < len(evidence) and evidence[end] is not None:
            path = state[:, None] - np.array([[0.0, 1.0], [1.0, 0.0]])
            trace.append(path.argmax(0))
            state = path.max(0) + [0.0, evidence[end]]
            end += 1
        k = state.argmax()
        span = []
        for back in trace[::-1]:
            span.append(("pick", "strum")[k])
            k = back[k]
        result.extend(span[::-1])
        start = end
    return result


def transition_cut(observed, before, after):
    """Allow just one supported change near an existing phrase boundary."""
    if {before, after} != {"pick", "strum"}:
        return None
    for cut in range(2, len(observed) - 1):
        left, right = observed[:cut], observed[cut:]
        if (
            left.count(before) >= 2
            and right.count(after) >= 2
            and after not in left
            and before not in right
            and left[-1] == before
            and right[0] == after
        ):
            return cut
    return None


def role_evidence(groups, descs, layers, ctx, axis, repeats, routes):
    """Use layer identity across barlines, including a sustained chord under a run."""
    width = ctx.count
    total = (len(axis) - 1) // width
    tables = []
    for src, (gs, d, o) in enumerate(zip(groups, descs, layers, strict=True)):
        per = [[] for _ in range(total)]
        for g in gs:
            j = int(np.argmin(abs(o["time"] - g.time)))
            b = int(d["bars"][j])
            per[b].append((g, src, j))
        tables.append(per)

    def features(block):
        if not block:
            return 0, 0, 0
        poly = []
        bass = []
        hits = []
        for g, src, j in block:
            score = g.score
            selected = np.flatnonzero(score >= max(0.13, 0.47 * score.max()))
            if not len(selected):
                continue
            bass.append(selected.min() + 21)
            poly.append(
                float(descs[src]["strum"][j]) + 0.35 * float(len(selected) >= 3)
            )
            hits.append(layers[src]["stroke"][j])
        if not bass:
            return 0, 0, 0
        return float(np.mean(poly)), float(np.median(bass)), float(np.mean(hits))

    stats = [[features(block) for block in per] for per in tables]
    ranks = np.zeros((total, len(tables)))
    for i, per in enumerate(tables):
        for b, block in enumerate(per):
            if not block:
                continue
            poly, bass, hit = stats[i][b]
            nearby = stats[i][max(0, b - 1) : b + 2]
            continuity = np.mean([v[0] for v in nearby])
            # Prefer the source carrying the coherent attack train over a
            # noisier spatial copy. Estimate its interval from this phrase.
            local = np.diff([g.time for g, _, _ in block])
            regularity = 0.0
            if len(local) >= 3:
                interval = np.median(local)
                regularity = np.mean(
                    np.exp(-0.5 * ((local / interval - 1) / 0.10) ** 2)
                )
                regularity *= min(1.0, len(local) / 5)
            ranks[b, i] = (
                1.5 * regularity
                + poly
                + 0.6 * continuity
                + 0.48 * hit
                + 0.14 * min(5, len(block))
                + 0.035 * (55 - bass)
            )
    # Empty bars can be a ringing chord or a rest. Do not reward switching
    # to the other guitar merely because it kept picking through that gap.
    for i, per in enumerate(tables):
        sounding = np.flatnonzero([bool(block) for block in per])
        for b in range(total):
            near = sounding[abs(sounding - b) <= 2]
            if not per[b] and len(near) and near.min() < b < near.max():
                ranks[b, i] = np.mean(ranks[near, i])
    # Avoid changing instruments every time one chord rings longer.
    weights = np.zeros(len(tables))
    trace = []
    for r in ranks:
        path = weights[:, None] - 0.7 * (1 - np.eye(len(tables)))
        trace.append(path.argmax(0))
        weights = path.max(0) + r
    best = weights.argmax()
    order = []
    for row in trace[::-1]:
        order.append(int(best))
        best = row[best]
    order.reverse()
    # Resolve technique on whole bars before pitch selection. Repeated phrases
    # can settle ambiguous bars, but never overrule clear attacks or a fill.
    modes = []
    for b, primary in enumerate(order):
        if not tables[primary][b]:
            modes.append("sustain")
            continue
        block = tables[primary][b]
        allrows = [r for per in tables for r in per[b]]
        broad = sum(
            (g.score >= max(0.13, 0.47 * g.score.max())).sum() >= 3 for g, _, _ in block
        )
        label = descs[primary]["labels"][b]
        if (
            "articulated" in descs[primary]
            and descs[primary]["articulated"][block[0][2]]
        ):
            modes.append("pick")
            continue
        if (
            (not broad and any(d["labels"][b] == "pick" for d in descs))
            or shared_plucks(block, allrows, layers)
            or (label == "pick" and broad * 2 < len(block))
        ):
            modes.append("pick")
        elif broad >= 2 and (broad * 2 >= len(block) or label == "strum"):
            modes.append("strum")
        else:
            modes.append("weak")
    anchors = modes.copy()
    for b, primary in enumerate(order):
        if modes[b] != "weak":
            continue
        peers, ending = repeats[primary]
        votes = (
            []
            if b in ending
            else [
                anchors[k] for k in peers[b] if k not in ending and order[k] == primary
            ]
        )
        if (
            b not in ending
            and 0 < b < total - 1
            and anchors[b - 1] == anchors[b + 1]
            and order[b - 1] == order[b + 1] == primary
        ):
            votes.extend([anchors[b - 1], anchors[b + 1]])
        for kind in ("strum", "pick"):
            if votes.count(kind) >= 2 and votes.count(kind) > len(votes) / 2:
                modes[b] = kind
    preference = []
    for b, primary in enumerate(order):
        block = tables[primary][b]
        if not block:
            preference.append(None)
            continue
        poly, bass, hit = stats[primary][b]
        if modes[b] == "weak":
            votes = sum(descs[src]["pick"][j] for _, src, j in block) / len(block)
            value = 2 * (poly - 0.45) + hit - 0.34 - votes
        else:
            value = 1.0 if modes[b] == "strum" else -1.0
            if anchors[b] != "weak":
                value *= 3.0
        preference.append(value)
    sequence = phrase_sequence(preference)
    # A transition can lead the next section or trail the previous one.
    # Test both sides without inventing any extra attack.
    splits = {}
    for b in range(1, total):
        before, after = sequence[b - 1 : b + 1]
        if {before, after} != {"pick", "strum"}:
            continue
        for k in (b - 1, b):
            if k in splits:
                continue
            block = tables[order[k]][k]
            observed = []
            for g, src, j in block:
                count = (g.score >= max(0.13, 0.47 * g.score.max())).sum()
                observed.append(
                    "strum"
                    if count >= 3 and descs[src]["strum"][j]
                    else "pick"
                    if count == 1 and descs[src]["pick"][j]
                    else None
                )
            cut = transition_cut(observed, before, after)
            if cut is not None:
                splits[k] = (cut, before, after)
                break
    rhythm = []
    line = []
    ordinary = []
    for b, primary in enumerate(order):
        block = tables[primary][b]
        allrows = sorted([r for per in tables for r in per[b]], key=lambda r: r[0].time)
        if not block:
            # A gap between picking bars can be filled by the other spatial
            # view of the same guitar. Keep that line on its existing staff.
            if (
                allrows
                and 0 < b < total - 1
                and sequence[b - 1] == sequence[b + 1] == "pick"
                and len({src for _, src, _ in allrows}) == 1
            ):
                sequence[b] = "pick"
                ordinary.extend(allrows)
            else:
                line.extend(allrows)
            continue
        bass = stats[primary][b][1]
        if b in splits:
            cut, before, after = splits[b]
            sequence[b] = before + ">" + after
            for i, row in enumerate(block):
                (
                    rhythm if (before if i < cut else after) == "strum" else ordinary
                ).append(row)
            attacks = np.array([g.time for g, _, _ in block])
            for g, src, j in allrows:
                if (
                    src != primary
                    and descs[src]["pick"][j]
                    and np.min(abs(attacks - g.time)) > 0.075
                ):
                    line.append((g, src, j))
            continue
        if sequence[b] == "pick":
            # When two sources move together, preserve a different pitch
            # contour rather than collapsing both into the louder pluck.
            independent = set()
            for src, per in enumerate(tables):
                if src == primary:
                    continue
                contrasts = []
                for g, _, j in per[b]:
                    ref = min(block, key=lambda item: abs(item[0].time - g.time))[0]
                    key = g.score.argmax()
                    if (
                        abs(g.time - ref.time) < 0.065
                        and g.score[key] > 0.2
                        and key != ref.score.argmax()
                        and ref.score[key] < 0.55 * ref.score.max()
                    ):
                        contrasts.append(key)
                if len(contrasts) >= 3 and len(set(contrasts)) >= 2:
                    independent.add(src)
            # Keep a picked phrase on the same instrument through a gap in strumming.
            for g, src, j in allrows:
                if src in independent or (
                    line
                    and line[-1][1] == src
                    and g.time - line[-1][0].time < np.median(np.diff(axis)) * 1.5
                ):
                    line.append((g, src, j))
                else:
                    ordinary.append((g, src, j))
            continue
        beat = np.median(np.diff(axis[b * width : b * width + width + 1]))
        attacks = np.array([g.time for g, _, _ in block])
        for g, src, j in allrows:
            d = descs[src]
            if (
                routes[src].get(g.time) == 1
                and d["pick"][j]
                and src != primary
                and np.min(abs(attacks - g.time)) > 0.055
            ):
                line.append((g, src, j))
                continue
            if src == primary:
                if d["pick"][j] and not d["strum"][j]:
                    line.append((g, src, j))
                else:
                    rhythm.append((g, src, j))
                continue
            separate = np.min(abs(attacks - g.time)) > min(0.085, 0.17 * beat)
            other = tables[src][b]
            values = [descs[src]["top"][k] for _, _, k in other]
            movement = len(set(values)) >= 2 and np.ptp(values) >= 2
            upper = np.argmax(g.score) + 21 >= bass + 5
            independent = sum(min(abs(attacks - a.time)) > 0.075 for a, _, _ in other)
            if (
                separate
                and (
                    d["pick"][j]
                    or (movement and independent >= 2 and (upper or not d["strum"][j]))
                )
                or not separate
                and d["pick"][j]
                and independent >= 2
            ):
                line.append((g, src, j))
    return (rhythm, line, ordinary), sequence


def chord_path(rows, ctx):
    """Decode chord changes from the rhythm guitar, local bass and harmonic context."""
    times = np.array([g.time for g, _, _ in rows])
    owners = np.clip(
        np.searchsorted(ctx.times, times + 0.04, side="right") - 1,
        0,
        len(ctx.times) - 1,
    )
    pc = (np.arange(88) + 21) % 12
    scores = []
    for (g, _, _), j in zip(rows, owners, strict=True):
        amp = g.score / np.maximum(g.score.max(), 1e-8)
        v = np.zeros(12)
        np.maximum.at(v, pc, amp)
        bass = np.flatnonzero(amp > 0.43)[0] + 21
        model = ctx.chords[j]
        support = v + 0.85 * ctx.evidence[j] + 0.36 * CHORDS[model]
        size = CHORDS.sum(1)
        score = (
            CHORDS @ support
            - 0.47 * size
            + 1.15 * (ROOTS == ROOTS[model])
            + 0.52 * (ROOTS == bass % 12)
            + 0.16 * ctx.scale[ROOTS]
        )
        score -= 0.36 * (CHORDS & ~ctx.scale).sum(1)
        score -= 0.55 * (size > 3) + 0.24 * (np.arange(len(size)) >= 36)
        active = np.flatnonzero(amp > 0.48)
        if (
            len(active) >= 2
            and active[1] - active[0] == 7
            and len(active) <= 3
            and not any((k - active[0]) % 12 in (3, 4) for k in active)
        ):
            score += 1.9 * ((ROOTS == (active[0] + 21) % 12) & (size == 2))
        scores.append(score)
    state = scores[0]
    trace = []
    diff_root = ROOTS[:, None] != ROOTS
    penalty = 0.75 * diff_root + 0.37 * (CHORDS[:, None] != CHORDS).sum(2)
    for i, s in enumerate(scores[1:], 1):
        new = ctx.chords[owners[i]]
        old = ctx.chords[owners[i - 1]]
        factor = (
            0.24
            if times[i] - times[i - 1] > 1.5
            else (0.48 if ROOTS[new] != ROOTS[old] else 1.35)
        )
        path = state[:, None] - factor * penalty
        trace.append(path.argmax(0))
        state = path.max(0) + s
    result = [int(state.argmax())]
    for a in trace[::-1]:
        result.append(int(a[result[-1]]))
    return [
        24 + g.fifth_root % 12 if getattr(g, "fifth_root", None) is not None else state
        for (g, _, _), state in zip(rows, reversed(result), strict=True)
    ]


def chord_track(rows, ctx, tuning):
    if not rows:
        return [], []
    states = chord_path(rows, ctx)
    output = []
    labels = []
    last = None
    chosen = {}
    for chord, ids in groupby(range(len(rows)), key=lambda i: states[i]):
        ids = list(ids)
        # Balance a repeated grip against register changes in later phrases.
        attacks = np.array([rows[i][0].score for i in ids])
        support = np.mean(
            attacks / np.maximum(attacks.max(1, keepdims=True), 1e-8), axis=0
        )
        peaks = np.bincount(attacks.argmax(1), minlength=88) / len(ids)
        support += 0.85 * peaks
        count = np.median([len(rows[i][0].notes) for i in ids])
        target = 3 if CHORDS[chord].sum() == 2 else np.clip(round(count) + 1, 4, 6)
        candidates = shapes(chord, tuning)

        dt = rows[ids[0]][0].time - rows[ids[0] - 1][0].time if ids[0] else 1.0

        def cost(candidate, last=last, target=target, support=support, dt=dt):

            difficulty, shape, notes = candidate
            motion = (
                0
                if last is None
                else sum(
                    min(abs(a - b), 5)
                    for a, b in zip(last, shape, strict=True)
                    if min(a, b) >= 0
                )
            )
            here = min((f for f in shape if f > 0), default=0)
            prev = min((f for f in last or () if f > 0), default=0)
            travel = max(0, abs(here - prev) - 1 - 14 * dt) if here and prev else 0
            return (
                difficulty
                + travel**2
                + 0.035 * motion
                + 0.22 * abs(len(notes) - target)
                - support[np.array(notes) - 21].sum()
            )

        if not candidates:
            raise ValueError(f"No fingering for {LABELS[chord]}")
        best = min(candidates, key=cost)
        prior = chosen.get(chord)
        if prior and cost(prior) <= cost(best) + 0.65:
            best = prior
        chosen[chord] = best
        _, shape, _notes = best
        last = shape
        for i in ids:
            g, _, _ = rows[i]
            start = g.time
            boundary = rows[i + 1][0].time if i + 1 < len(rows) else float("inf")
            length = np.median([n[1] - n[0] for n in g.notes])
            gap = boundary - start
            stop = (
                boundary
                if gap < 0.75 and length >= 0.55 * gap
                else min(boundary, start + max(0.06, length))
            )
            if stop <= start:
                continue
            velocity = max(n[3] for n in g.notes)
            labels.append((start, LABELS[chord], shape))
            for s, f in enumerate(shape):
                if f >= 0:
                    output.append([start, float(stop), tuning[s] + f, velocity, s, f])
    return output, labels


def melodic(rows, tuning, *, spectra=None, layers=None, boundaries=()):
    """Pick the moving voice, keeping one pitch for each real pluck."""
    choices = []
    for g, src, j in sorted(rows, key=lambda row: row[0].time):
        if choices and g.time - choices[-1].time < 0.055:
            if g.score.max() <= choices[-1].score.max():
                continue
            choices.pop()
        prior = (
            choices[-1].notes[0][2]
            if choices and g.time - choices[-1].time < 0.6
            else None
        )
        possible = [n for n in g.notes if n[2] >= tuning[0]]
        best = max(
            possible,
            key=lambda n: (
                g.score[n[2] - 21]
                - (0.012 * min(16, abs(prior - n[2])) if prior else 0)
            ),
        )
        picked = [best]
        if g.pair:
            picked.extend(n for n in possible if n[2] != best[2])
        choices.append(
            Attack(g.time, g.score, g.onset, g.post, [(g.time, *n[1:]) for n in picked])
        )
    if not choices:
        return []
    if spectra is not None:
        from lead_release import releases

        releases(
            choices, {g.time: src for g, src, _ in rows}, layers, spectra, boundaries
        )
    _, path = plan(
        choices,
        {"tuning": list(tuning), "capo": 0, "cost": 0.0},
        preserve_ringing=spectra is not None,
    )
    return sustain(choices, path)[0]


def distinct_lines(groups, descs, primary, other):
    """Compare simultaneous attacks by pitch, not just time. A repeated
    independent contour can share the beat with the accompaniment."""
    if not primary:
        return other
    primary = sorted(primary, key=lambda r: r[0].time)
    times = np.array([r[0].time for r in primary])
    chosen = {(src, j) for _, src, j in primary}
    candidates = {(src, j): row for row in other for _, src, j in [row]}
    for src, gs in enumerate(groups):
        series = []
        for g in gs:
            j = int(np.argmin(abs(descs[src]["time"] - g.time)))
            if (src, j) in chosen:
                continue
            k = int(np.argmin(abs(times - g.time)))
            ref, channel, _ = primary[k]
            if channel == src or abs(ref.time - g.time) > 0.8:
                continue
            a, b = g.score, ref.score
            key = int(a.argmax())
            if a[key] < 0.17:
                continue
            sim = float(a @ b / max(1e-9, np.linalg.norm(a) * np.linalg.norm(b)))
            shared = abs(ref.time - g.time) < 0.065
            if shared and sim > 0.82 and b[key] > 0.6 * b.max():
                candidates.pop((src, j), None)
                continue
            novel = (b[key] < 0.4 * b.max() and sim < 0.73) or (
                not shared and abs(ref.time - g.time) > 0.105
            )
            if novel:
                series.append((g, src, j))
        for k, row in enumerate(series):
            g, _, j = row
            near = [
                v
                for v, _, _ in series[max(0, k - 4) : k + 5]
                if abs(v.time - g.time) < 1.1
            ]
            if len(near) >= 3 and (
                len({v.score.argmax() for v in near}) >= 2 or descs[src]["strum"][j]
            ):
                candidates[src, j] = row
    return sorted(candidates.values(), key=lambda r: r[0].time)


def voice_plan(rows, descs, count, prior=None):
    """Infer each staff from its own attacks, including double-tracked strums."""
    blocks = [[] for _ in range(count)]
    for row in rows:
        g, src, j = row
        block = blocks[descs[src]["bars"][j]]
        if block and g.time - block[-1][0].time < 0.055:
            if g.score.max() <= block[-1][0].score.max():
                continue
            block.pop()
        block.append(row)
    evidence = []
    for b, block in enumerate(blocks):
        if not block:
            evidence.append(None)
            continue
        wide = singles = 0
        fifths = []
        pitches = []
        for g, src, j in block:
            struck = (g.score >= max(0.14, 0.45 * g.score.max())) & (g.onset > 0.09)
            ids = np.flatnonzero(struck)
            wide += int(len(ids) >= 3 and np.ptp(ids) >= 7)
            if len(ids) >= 2 and ids[1] - ids[0] == 7 and ids[0] + 21 < 55:
                fifths.append(ids[0])
            singles += int(len(ids) <= 1 or descs[src]["pick"][j])
            pitches.append(g.score.argmax())
        strength = (4 * wide - 1.5 * singles) / len(block) - 0.75
        if len(set(pitches)) >= 3 and wide * 2 < len(block):
            strength -= 0.65
        if prior is None and (wide < 2 or 2 * wide < len(block)):
            strength = min(-1.25, strength)
        if prior is not None:
            strength += 2.3 if prior[b] == "strum" else -2.3
        if (
            len(fifths) >= 3
            and len(fifths) >= 0.5 * len(block)
            and len(set(fifths)) < len(fifths)
        ):
            strength = max(strength, 2.4)
        if (
            sum(
                "articulated" in descs[s] and descs[s]["articulated"][j]
                for _, s, j in block
            )
            > len(block) / 2
        ):
            strength = min(strength, -2.5)
        if prior is None and any(j in descs[s].get("solo", ()) for _, s, j in block):
            strength = min(strength, -2.5)
        evidence.append(strength)
    modes = phrase_sequence(evidence)
    if prior is None:
        # A handful of simultaneous strings inside a lead does not imply a
        # change to rhythm guitar. Check continuity in register at both ends.
        for b, mode in enumerate(modes):
            if mode != "strum" or not b or modes[b - 1] != "pick":
                continue
            end = b
            while end < len(modes) and modes[end] == "strum":
                end += 1
            if end == len(modes) or modes[end] != "pick":
                continue
            block = [row for part in blocks[b:end] for row in part]
            if len(block) > len(blocks[b - 1]) + len(blocks[end]):
                continue
            prior_keys = [g.score.argmax() for g, _, _ in blocks[b - 1] + blocks[end]]
            center = np.median(prior_keys)
            contour = []
            for g, _, _ in block:
                keys = np.flatnonzero(g.score >= 0.58 * g.score.max())
                contour.append(min(keys, key=lambda k: abs(k - center)))
            if (
                len(set(contour)) >= 2
                and np.mean(abs(np.asarray(contour) - center) <= 5) >= 0.75
            ):
                modes[b:end] = ["pick"] * (end - b)
                for _, s, j in block:
                    descs[s].setdefault("solo", set()).add(j)
    for b, block in enumerate(blocks):
        if prior and ">" in prior[b]:
            modes[b] = prior[b]
    return blocks, modes


def plan_technique(descs, layers, ctx, axis, repeated, routes):
    from string_attacks import follow_sources, picked_phrases

    for o, d in zip(layers, descs, strict=True):
        if "waveform" in o and len(o["time"]):
            d["energy"], d["articulated"] = picked_phrases(o, d)
    groups = [
        [
            Attack(float(t), o["score"][j], o["onset"][j], o["post"][j], [])
            for j, t in enumerate(o["time"])
            if o["score"][j].max() >= 0.085
        ]
        for o in layers
    ]
    rows, sequence = role_evidence(groups, descs, layers, ctx, axis, repeated, routes)
    follow_sources(groups, descs, rows, sequence)
    rhythm, line, ordinary = rows
    primary = sorted(rhythm + ordinary, key=lambda r: r[0].time)
    line = distinct_lines(groups, descs, primary, line)
    # An isolated pitch already in a nearby stroke is often leakage.
    # Require independent timing or a continuing phrase on that layer.
    beat = float(np.median(np.diff(axis)))
    kept = []
    times = np.array([g.time for g, _, _ in rhythm])
    for i, row in enumerate(line):
        g, src, _ = row
        nearby = any(
            other == src and abs(a.time - g.time) < 2 * beat
            for a, other, _ in line[max(0, i - 4) : i] + line[i + 1 : i + 5]
        )
        if not nearby and len(times):
            k = int(np.argmin(abs(times - g.time)))
            chord = rhythm[k][0]
            top = int(g.score.argmax())
            if (
                abs(times[k] - g.time) < 0.2 * beat
                and chord.score[top] > 0.35 * chord.score.max()
            ):
                continue
            if g.score.max() < 0.5 * np.median([a.score.max() for a in groups[src]]):
                continue
        kept.append(row)
    line = kept
    plan = [{} for _ in layers]
    sequences = []
    for staff, entries in enumerate((primary, line)):
        blocks, modes = voice_plan(
            entries, descs, len(sequence), sequence if staff == 0 else None
        )
        sequences.append(modes)
        for b, block in enumerate(blocks):
            for g, src, j in block:
                stroke = modes[b] == "strum" or (
                    ">" in modes[b] and any(g is r[0] for r in rhythm)
                )
                role = (0 if stroke else 2) if not staff else (3 if stroke else 1)
                plan[src][g.time] = (role, j)
    return plan, sequences[0], sequences[1]


def counterline(rhythm, accompaniment, occupied, layers, descs, secondary):
    """Keep a high moving voice independently rearticulated over a full grip.
    Do not infer attacks from the pulse, or echo the whole accompaniment."""
    from note_comparison import releases

    if not rhythm:
        return []
    played = {}
    for n in accompaniment:
        played.setdefault(n[0], set()).add(n[2])
    busy = np.array([g.time for g, _, _ in occupied])
    candidates = []
    for g, src, j in rhythm:
        layer = layers[src]
        if abs(layer["time"][j] - g.time) > 0.055:
            continue
        b = descs[src]["bars"][j]
        shape = played.get(g.time, set())
        if (
            secondary[b] == "strum"
            or len(shape) < 3
            or np.any(abs(busy - g.time) < 0.10)
        ):
            continue
        idx = round(g.time * 100)
        v = layer["score"][j]
        fresh = (
            (v >= max(0.27, 0.56 * v.max()))
            & (layer["onset"][j] > 0.18)
            & (layer["rise"][j] > 0.22)
        )
        for key in np.argsort(-v):
            pitch = int(key + 21)
            if not fresh[key] or pitch in shape or pitch < min(shape) + 10:
                continue
            frames = layer["frame"][idx + 2 : idx + 15, key]
            if len(frames) < 8 or np.median(frames) < 0.52:
                continue
            if any(
                pitch - p in (12, 19, 24)
                and layer["rise"][j, p - 21] > 0.8 * layer["rise"][j, key]
                for p in shape
            ):
                continue
            candidates.append((g, src, j, b, pitch))
            break
    extra = []
    for i, (g, src, j, b, pitch) in enumerate(candidates):
        contour = {
            q
            for h, source, _, _, q in candidates[max(i - 6, 0) : i + 7]
            if source == src and abs(h.time - g.time) < 1.5 and abs(q - pitch) <= 9
        }
        if len(contour) < 3:
            continue
        o = layers[src]
        note = releases(
            [(g.time, pitch, float(o["velocity"][j, pitch - 21]))],
            o["frame"],
            o["offset"],
        )
        if not note:
            continue
        extra.append((Attack(g.time, g.score, g.onset, g.post, note), src, j))
        secondary[b] = "pick"
    return extra


def perform(groups, plan, ctx, layers, descs, secondary, axis, sequence):
    from voice_recovery import candidates, fill_plucks, moving_line, recover_fifths

    parts = [[], [], [], []]
    for src, gs in enumerate(groups):
        for g in gs:
            role, j = plan[src][id(g)]
            parts[role].append((g, src, j))
    for part in parts:
        part.sort(key=lambda r: r[0].time)

    peaks = [
        candidates(layer, src, axis, ctx.count) for src, layer in enumerate(layers)
    ]
    recover_fifths(parts, peaks, layers, descs, (sequence, secondary))

    from lead_phrases import collect_strums, follow

    original_strums = list(parts[0])
    freed = collect_strums(parts, descs, sequence, secondary, axis, ctx.count, layers)

    def setup_for(rows):
        bottom = min(
            (max(n[2] for n in g.notes) for g, _, _ in rows), default=STANDARD[0]
        )
        if bottom >= STANDARD[0]:
            return STANDARD
        # Drop the sixth string by at most a tone relative to the others.
        return (bottom, *(v + min(0, bottom - 38) for v in STANDARD[1:]))

    out = []
    chord_names = []
    for staff, (rhythm, ordinary) in enumerate(
        ((parts[0], parts[2]), (parts[3], parts[1]))
    ):
        if staff and out:
            ordinary.extend(
                counterline(
                    parts[0], out[0][1], ordinary + rhythm, layers, descs, secondary
                )
            )
            ordinary.extend(
                moving_line(peaks, layers, out[0][1], ordinary + rhythm, secondary)
            )
            ordinary.sort(key=lambda r: r[0].time)
            from voice_recovery import melodic_path

            melodic_path(ordinary, layers, out[0][1])
            from voice_recovery import sustained_line

            ordinary.extend(
                sustained_line(
                    layers, axis, ctx.count, out[0][1], ordinary + rhythm, secondary
                )
            )
            from phrase_residual import (
                RATE,
                lead_events,
                residual,
                suppress_doubled_bass,
            )
            from solo_contour import complete
            from string_attacks import upper_phrases

            ordinary.extend(
                upper_phrases(
                    layers, axis, ctx.count, out[0][1], ordinary + rhythm, secondary
                )
            )
            stereo = layers[0].get("stereo")
            spectra = (
                residual(stereo)
                if stereo is not None and len(stereo) >= 12 * RATE
                else None
            )
            extra, confirmed = lead_events(
                layers[0].get("stereo"),
                layers,
                axis,
                ctx.count,
                out[0][1],
                ordinary + rhythm,
                secondary,
                spectra,
            )
            ordinary.extend(extra)
            suppress_doubled_bass(ordinary, out[0][1], confirmed)
            candidates = complete(
                spectra, layers, axis, ctx.count, out[0][1], ordinary, rhythm, secondary
            )
        ordinary.extend(
            fill_plucks(
                peaks,
                layers,
                ordinary,
                reduce(operator.iadd, parts, []),
                secondary if staff else sequence,
            )
        )
        if staff and out:
            from solo_contour import bridge_chords, reassign

            reassign(
                spectra, layers, axis, ctx.count, out[0][1], ordinary, rhythm, secondary
            )
            from melody_evidence import refine

            refine(ordinary, rhythm, out[0][1], layers, axis, ctx.count, secondary)
            follow(
                ordinary, rhythm, out[0][1], layers, axis, ctx.count, secondary, freed
            )
            bridge_chords(
                candidates,
                spectra,
                layers,
                axis,
                ctx.count,
                out[0][1],
                ordinary,
                rhythm,
                secondary,
            )
            from lead_repluck import recover

            recover(ordinary, rhythm, out[0][1], layers, axis, ctx.count, secondary)
        from lead_register import resolve

        resolve(ordinary, layers, out[0][1] if staff and out else (), axis)
        tuning = setup_for(ordinary)
        chords, labels = chord_track(rhythm, ctx, tuning)
        if not staff and len(original_strums) < len(rhythm):
            # A transferred chord must not rewrite subsequent grips and
            # suppress unrelated lead pitches as duplicate chord tones.
            previous, names_before = chord_track(original_strums, ctx, tuning)
            original_times = {g.time for g, _, _ in original_strums}
            chords = sorted(
                previous + [n for n in chords if n[0] not in original_times]
            )
            labels = sorted(
                names_before + [n for n in labels if n[0] not in original_times]
            )
        picked = melodic(
            ordinary,
            tuning,
            spectra=spectra if staff and out else None,
            layers=layers,
            boundaries=sorted(t for t, _, _ in labels),
        )
        notes = sorted(chords + picked)
        if not notes:
            continue
        starts = sorted({n[0] for n in notes})
        names = {t for t, _, _ in labels}
        limits = dict(pairwise(starts))
        for n in notes:
            if n[0] in limits and (n[0] in names or limits[n[0]] in names):
                n[1] = min(n[1], limits[n[0]])
        # Any ringing string must stop before the next full grip.
        boundaries = [t for t, _, _ in labels]
        for n in notes:
            k = np.searchsorted(boundaries, n[0], side="right")
            if k < len(boundaries):
                n[1] = min(n[1], boundaries[k])
        setup = {
            "role": f"Гитара {staff + 1}",
            "tuning": list(tuning),
            "capo": 0,
            "sources": {g.time: src for g, src, j in rhythm + ordinary},
        }
        verify(notes, setup)
        out.append((setup, notes))
        chord_names.append(labels)
    return out, chord_names


def add_harmony(part, notes, labels):
    from xml.etree import ElementTree as ET

    from tonal_context import NAMES

    kinds = {
        "": "major",
        "m": "minor",
        "5": "power",
        "dim": "diminished",
        "sus2": "suspended-second",
        "sus4": "suspended-fourth",
        "7": "dominant",
        "m7": "minor-seventh",
        "maj7": "major-seventh",
    }
    names = {t: name for t, name, _ in labels}
    starts = iter(sorted({n[0] for n in notes}))
    for m in part.findall("measure"):
        last = None
        for group in fresh_groups(m):
            n = group[0]
            name = names.get(next(starts))
            if not name or name == last:
                continue
            last = name
            base = NAMES[ROOTS[LABELS.index(name)]]
            h = ET.Element("harmony")
            root = ET.SubElement(h, "root")
            ET.SubElement(root, "root-step").text = base[0]
            if len(base) > 1:
                ET.SubElement(root, "root-alter").text = "1" if base[1] == "#" else "-1"
            suffix = name[len(base) :]
            ET.SubElement(h, "kind", text=suffix).text = kinds[suffix]
            m.insert(list(m).index(n), h)
    if next(starts, None) is not None:
        raise ValueError("Lost guitar attack in XML")


def fresh_groups(measure):
    groups = []
    for n in measure.findall("note"):
        if n.find("chord") is None:
            groups.append([])
        if n.find("pitch") is not None and n.find("tie[@type='stop']") is None:
            groups[-1].append(n)
    return [g for g in groups if g]


def check_plan(tracks, bars, sequence, secondary=None):
    """Count fresh attacks only. Held notes never change a bar's technique."""
    from collections import Counter

    for staff, events in enumerate(tracks):
        counts = Counter(e["tick"] for e in events)
        actual = {}
        for tick, count in sorted(counts.items()):
            b = tick // bars[0]["ticks"]
            if staff and isinstance(secondary, set) and b not in secondary:
                raise ValueError(f"Unplanned second guitar in measure {b + 1}")
            mode = (
                (secondary[b] if isinstance(secondary, list) else "pick")
                if staff
                else sequence[b]
            )
            kind = "pick" if count <= 2 else "strum"
            seen = actual.setdefault(b, [])
            if not seen or seen[-1] != kind:
                seen.append(kind)
            if kind not in mode.split(">") or (
                len(seen) > 1 and ">".join(seen) != mode
            ):
                raise ValueError(
                    f"Technique mismatch in measure {b + 1}, staff {staff + 1}: {mode}, {count} notes"
                )
