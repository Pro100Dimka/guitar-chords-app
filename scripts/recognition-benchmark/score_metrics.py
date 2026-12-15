"""Pure, fixed-tolerance note and score evaluation; never used by inference."""
import bisect
import collections
import math


def match(ref, pred, tol):
    """Maximum matching for equal-width onset windows within each MIDI pitch."""
    groups = collections.defaultdict(collections.deque)
    for p in sorted(pred, key=lambda x: x[0]):
        groups[p[2]].append(p)
    for r in sorted(ref, key=lambda x: x[0]):
        q = groups[r[2]]
        while q and q[0][0] < r[0] - tol:
            q.popleft()
        if q and q[0][0] <= r[0] + tol:
            yield r, q.popleft()


def note_stats(ref, pred):
    pairs = list(match(ref, pred, 0.050))
    n = len(pairs)
    offsets = sum(abs(p[1] - r[1]) <= max(0.05, 0.2 * (r[1] - r[0])) for r, p in pairs)
    d = {
        "predicted": len(pred),
        "matches": n,
        "missed": len(ref) - n,
        "extra": len(pred) - n,
        "duration_recall": sum(
            abs((p[1] - p[0]) - (r[1] - r[0])) <= max(0.05, 0.2 * (r[1] - r[0]))
            for r, p in pairs
        )
        / max(1, len(ref)),
        "precision": n / max(1, len(pred)),
        "recall": n / max(1, len(ref)),
        "f1": 2 * n / max(1, len(pred) + len(ref)),
        "release_recall": offsets / max(1, len(ref)),
        "release_given_hit": offsets / max(1, n),
    }
    if ref and len(ref[0]) >= 4 and ref[0][3] is not None and (not pred or len(pred[0]) >= 4):
        d["notated_duration_recall"] = sum(
            abs(p[3] - r[3]) <= 1 / 48 + 1e-9 for r, p in pairs
        ) / len(ref)
    return d


def to_music(tab, duration):
    if not tab:
        return [], [], []
    notes = []
    bars = []
    meters = []
    for ti, track in enumerate([tab, *tab.get("tracks", [])]):
        offset = track.get("audioOffset", 0)
        # The player keeps measured rubato but rescales it at a changed tempo.
        bpm = tab["tempo"]
        speed = bpm * 24 / 60
        scale = track.get("sourceTempo", track["tempo"]) / bpm
        grid = track.get("grid", [])
        if grid:
            ticks = []
            seconds = []
            for b in grid:
                origin = grid[0]["beats"][0]
                beats = [origin + (s - origin) * scale for s in b["beats"]]
                if ti == 0:
                    if not b.get("pickup"):
                        bars.append(beats[0])
                    meters.append(
                        (beats[0], beats[-1], [b["numerator"], b["denominator"]])
                    )
                for j, s in enumerate(beats[:-1]):
                    ticks.append(b["tick"] + j * 96 / b["denominator"])
                    seconds.append(s)
            ticks.append(b["tick"] + (len(beats) - 1) * 96 / b["denominator"])
            seconds.append(beats[-1])

            def clock(t, ticks=ticks, seconds=seconds, speed=speed):
                if t >= ticks[-1]:
                    return seconds[-1] + (t - ticks[-1]) / speed
                i = min(max(bisect.bisect_right(ticks, t) - 1, 0), len(ticks) - 2)
                return seconds[i] + (seconds[i + 1] - seconds[i]) * (t - ticks[i]) / (
                    ticks[i + 1] - ticks[i]
                )
        else:

            def clock(t, offset=offset, speed=speed):
                return offset + t / speed

            if ti == 0:
                num = track["beatsPerBar"]
                den = track.get("beatUnit", 4)
                length = 96 * num / den / speed
                nbar = track.get("barCount", math.ceil((duration - offset) / length))
                bars = [offset + k * length for k in range(nbar)]
                meters = [(offset, offset + length * nbar, [num, den])]
        tuning = track.get("tuning", [40, 45, 50, 55, 59, 64])
        tie = {}
        for note in sorted(track["notes"], key=lambda n: n["tick"]):
            string = note["string"]
            pitch = tuning[string] + note["fret"]
            start = note["tick"]
            end = start + note.get("duration", 24)
            prev = tie.pop(string, None)
            if prev and abs(prev[0] - start) < 0.001 and prev[1] == pitch:
                event = notes[prev[2]]
                event[1] = clock(end)
                event[3] += (end - start) / 24
                idx = prev[2]
            else:
                notes.append(
                    [
                        clock(start),
                        clock(end),
                        pitch,
                        (end - start) / 24,
                        note.get("soundingSeconds"),
                        note.get("attackKind"),
                        ti,
                        note.get("attackSeconds"),
                        string,
                    ]
                )
                idx = len(notes) - 1
            if note.get("tie"):
                tie[string] = end, pitch, idx
    # Unmetered tablatures carry a layout clock. Their notes still play, but
    # technical page dividers provide no evidence for tempo, meter or downbeats.
    return (notes, [], []) if tab.get("unmetered") else (notes, bars, meters)


def compare_bar_lines(reference_bars, bars):
    """One-to-one downbeats, explicit misses, extras and count, no terminal cut."""

    def events(times):
        return [(t, t, 0, i + 1) for i, t in enumerate(times)]

    ref = events(reference_bars)
    observed = events(bars)
    pairs = list(match(ref, observed, 0.07))
    assigned = {r[3]: x for r, x in pairs}
    taken = {x[3] for _, x in pairs}
    rows = []
    for t, _, _, i in ref:
        hit = assigned.get(i)
        rows.append(
            {
                "status": "match" if hit else "missed",
                "reference_index": i,
                "reference_s": t,
                "predicted_index": hit[3] if hit else None,
                "predicted_s": hit[0] if hit else None,
                "error_ms": 1000 * (hit[0] - t) if hit else None,
                "nearest_ms": 1000 * min(abs(o - t) for o in bars) if bars else None,
            }
        )
    for t, _, _, i in observed:
        if i not in taken:
            rows.append({"status": "extra", "predicted_index": i, "predicted_s": t})
    n = len(pairs)
    size = len(ref)
    diff = len(bars) - size
    return {
        "reference_bars": size,
        "bar_matches": n,
        "bar_f1": 2 * n / max(1, size + len(bars)),
        "bar_precision": n / max(1, len(bars)),
        "bar_recall": n / max(1, size),
        "bar_exact": int(bool(bars) and diff == 0),
        "bar_count_error": diff,
        "bar_missed": size - n,
        "bar_extra": len(bars) - n,
        "bar_all_correct": int(bool(bars) and size == len(bars) == n),
    }, rows

