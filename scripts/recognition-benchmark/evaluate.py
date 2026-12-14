"""Independent scorer: reads JSON predictions and ground truth, never invokes inference."""

import os

os.environ["OPENBLAS_NUM_THREADS"] = "1"
import argparse
import bisect
import collections
import csv
import functools
import json
import math
import re
import statistics
import zipfile
from pathlib import Path

import mido
from mir_eval import chord
from run_audio import tasks
from scipy.optimize import linear_sum_assignment
from slakh_holdout import manifest


@functools.lru_cache(None)
def chord_key(s, app):
    if s in ("N", "X"):
        return s
    if app:
        m = re.fullmatch(r"([A-G][b#]?)([^/]*)(?:/([A-G][b#]?))?", s)
        if not m:
            raise ValueError(s)
        name, quality, inversion = m.groups()
        quality = {
            "": "maj",
            "m": "min",
            "5": "(1,5)",
            "6": "maj6",
            "m6": "min6",
            "m7": "min7",
            "m9": "min9",
            "m7b5": "hdim7",
            "add9": "maj(9)",
            "madd9": "min(9)",
            "mMaj7": "minmaj7",
            "7sus4": "sus4(b7)",
            "7b5": "7(*5,b5)",
            "7#5": "7(*5,#5)",
            "7b9": "7(b9)",
            "7#9": "7(#9)",
        }.get(quality, quality)
        s = name + ":" + quality
    root, tones, bass = chord.encode(s, reduce_extended_chords=True)
    if app and inversion:
        bass = (chord.pitch_class_to_semitone(inversion) - root) % 12
    return int(root), tuple(tones > 0), int(bass)


def reference(key, ds):
    ref = Path("references") / (key + ".json")
    if ref.exists():
        return json.loads(ref.read_text())
    if ds == "GAPS":
        prefix = Path("gaps") / key
        midi = mido.MidiFile(prefix.with_suffix(".mid"))
        act = collections.defaultdict(collections.deque)
        notes = []
        t = 0
        for msg in midi:
            t += msg.time
            if msg.type not in ("note_off", "note_on"):
                continue
            a = act[msg.channel, msg.note]
            if msg.type == "note_on" and msg.velocity:
                a.append(t)
            elif a:
                notes.append((a.popleft(), t, msg.note))
        sync = json.loads(prefix.with_suffix(".json").read_text())
        bars = [x[1] for x in sync[:-1]]
        v = {"notes": sorted(notes), "bars": bars}
    elif ds == "EGSet12":
        ann = json.loads(Path("electric", key + ".jams").read_text())["annotations"]
        notes = sorted(
            (x["time"], x["time"] + x["duration"], round(x["value"]))
            for a in ann
            if a["namespace"] == "note_midi"
            for x in a["data"]
        )
        tempo = next(a["data"][0]["value"] for a in ann if a["namespace"] == "tempo")
        v = {"notes": notes, "tempo": tempo}
    elif ds == "GuitarSet":
        with zipfile.ZipFile("annotation.zip") as z:
            ann = json.loads(z.read(key + ".jams"))["annotations"]
        notes = sorted(
            (x["time"], x["time"] + x["duration"], round(x["value"]))
            for a in ann
            if a["namespace"] == "note_midi"
            for x in a["data"]
        )
        beats = next(a["data"] for a in ann if a["namespace"] == "beat_position")
        bars = [x["time"] for x in beats if x["value"]["position"] == 1]
        meter = beats[0]["value"]
        assert all(
            x["value"]["num_beats"] == meter["num_beats"]
            and x["value"]["beat_units"] == meter["beat_units"]
            for x in beats
        )
        tempo = next(a["data"][0]["value"] for a in ann if a["namespace"] == "tempo")
        v = {
            "notes": notes,
            "bars": bars,
            "meter": [meter["num_beats"], meter["beat_units"]],
            "tempo": tempo,
        }
        if key.endswith("_comp"):
            chords = [a for a in ann if a["namespace"] == "chord"]
            if len(chords) > 1:
                v["chords"] = [
                    (x["time"], x["time"] + x["duration"], x["value"])
                    for x in chords[-1]["data"]
                ]
    else:
        return json.loads((Path("synth") / (key + ".json")).read_text())
    ref.parent.mkdir(exist_ok=True)
    tmp = ref.with_suffix(".new")
    tmp.write_text(json.dumps(v))
    tmp.replace(ref)
    return v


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


def interval_accuracy(ref, pred, duration, key=lambda value, app: value):
    correct = total = 0
    i = 0
    for start, end, label in ref:
        if label == "X":
            continue
        target = key(label, False)
        for frame in range(
            max(0, math.ceil(start * 100 - 0.5)),
            math.ceil(min(duration, end) * 100 - 0.5),
        ):
            t = (frame + 0.5) / 100
            total += 1
            while i < len(pred) and pred[i][1] <= t:
                i += 1
            if i < len(pred) and pred[i][0] <= t and key(pred[i][2], True) == target:
                correct += 1
    return correct / max(1, total)


def gesture_recall(reference, prediction, labels):
    """Additional attack diagnostic, separate from time-weighted preset accuracy."""

    def groups(rows):
        attacks = []
        for t, kind in sorted(rows, key=lambda row: row[0]):
            if not attacks or t - attacks[-1][0] > 0.035:
                attacks.append((t, collections.Counter(), 0))
            attacks[-1][1][kind] += 1
        return [(t, counts.most_common(1)[0][0], 0) for t, counts, _ in attacks]

    truth = groups(
        (n[0], kind)
        for n in reference
        if n[4] == 0
        for start, stop, kind in labels
        if start <= n[0] < stop
    )
    predicted = groups(
        (n[0], "picking" if n[5] == "arpeggio" else n[5]) for n in prediction
    )
    hits = sum(a[1] == b[1] for a, b in match(truth, predicted, 0.05))
    return hits / max(1, len(truth))


def prediction(tab, raw):
    """Legacy imports stored an 80 BPM fallback without an unmetered flag."""
    if not tab or tab.get("grid") or raw.get("tempo") is not None:
        return tab
    return {**tab, "unmetered": True}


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


def compare_tracks(reference_notes, notes):
    """One global, fixed permutation per song. A mixed track can match only one part."""
    sources = collections.defaultdict(list)
    output = collections.defaultdict(list)
    for note in reference_notes:
        sources[note[4] if len(note) >= 5 else 0].append(note)
    for note in notes:
        output[note[6]].append(note)
    truth = sorted(sources)
    views = sorted(output)
    assigned = {}
    if sources and output:
        weights = [
            [sum(1 for _ in match(sources[r], output[p], 0.05)) for p in views]
            for r in truth
        ]
        left, right = linear_sum_assignment(weights, maximize=True)
        assigned = {
            truth[i]: views[j] for i, j in zip(left, right) if weights[i][j] > 0
        }
    rows = []
    for key in truth:
        track = assigned.get(key)
        rows.append(
            {
                "reference_track": key,
                "predicted_track": track,
                "reference_notes": len(sources[key]),
                **note_stats(sources[key], output.get(track, [])),
            }
        )
    for key in views:
        if key not in assigned.values():
            rows.append(
                {
                    "reference_track": None,
                    "predicted_track": key,
                    "reference_notes": 0,
                    **note_stats([], output[key]),
                }
            )
    hits = sum(row["matches"] for row in rows)
    return {
        "reference_tracks": len(truth),
        "tab_tracks": len(views),
        "track_exact": int(bool(views) and len(views) == len(truth)),
        "track_matches": hits,
        "track_recall": hits / max(1, len(reference_notes)),
        "track_precision": hits / max(1, len(notes)),
        "track_f1": 2 * hits / max(1, len(reference_notes) + len(notes)),
    }, rows


def tempo_hit(value, reference):
    """Inclusive two-percent tolerance, including exactly 98 or 102 vs 100."""
    return int(value is not None and abs(value - reference) <= 0.02 * reference + 1e-10)


def score_timeline(tab, dur, ref, pred, bars, meters):
    truth = ref["notes"]
    d = {
        "tab_bars": len(bars),
        "tab_exists": int(bool(tab)),
        "unmetered": int(bool(tab and tab.get("unmetered"))),
    }
    barlines = []
    if "bars" in ref:
        summary, barlines = compare_bar_lines(ref["bars"], bars)
        d.update(summary)
    summary, tracks = compare_tracks(truth, pred)
    d.update(summary)
    measured = []
    for event in pred:
        if event[4] is not None:
            t = event[7] if event[7] is not None else event[0]
            measured.append((t, t + event[4], event[2]))
    measured_stats = note_stats(truth, measured)
    d["measured_attacks"] = len(measured)
    d["measured_release_recall"] = measured_stats["release_recall"]
    d["tab_physical_duration_recall"] = measured_stats["duration_recall"]
    d.update({"tab_" + k: v for k, v in note_stats(truth, pred).items()})
    if "meter" in ref or "meters" in ref:
        d["meter_accuracy"] = interval_accuracy(
            ref["meters"] if "meters" in ref else [(0, dur, ref["meter"])], meters, dur
        )
    if "tempo" in ref:
        d["tab_tempo"] = tab.get("tempo") if tab and not tab.get("unmetered") else None
        d["tab_tempo_ok"] = tempo_hit(d["tab_tempo"], ref["tempo"])
    return d, barlines, tracks


def timeline_changes(before, after):
    """Check exact event identity and timing after persistence, not 50 ms tolerance."""

    def events(rows):
        per_pitch = collections.defaultdict(list)
        for e in rows:
            per_pitch[e[6], e[2], e[8]].append(e[:2])
        return per_pitch

    source, restored = events(before), events(after)
    delta = []
    changed = 0
    for key in source.keys() | restored.keys():
        changed += abs(len(source[key]) - len(restored[key]))
        for original, saved in zip(source[key], restored[key]):
            drift = max(abs(a - b) for a, b in zip(original, saved))
            delta.append(drift)
            changed += drift > 1e-6
    return {
        "reopen_changed_notes": changed,
        "reopen_max_drift_ms": 1000 * max(delta, default=0),
        "reopen_timing_exact": int(bool(before) and not changed),
    }


def compute(key, ds, raw, score, ref, detailed=None):
    dur = raw["duration"]
    tab = prediction(score.get("tab"), raw)
    native = [(n["start"], n["end"], n["midi"]) for n in raw.get("noteEvents", [])]
    pred, bars, meters = to_music(tab, dur)
    truth = ref["notes"]

    d = {"seconds": dur, "reference_notes": len(truth)}
    d.update({"native_" + k: v for k, v in note_stats(truth, native).items()})
    if "tempo" in ref:
        d["reference_tempo"] = ref["tempo"]
        d["native_tempo"] = raw.get("tempo")
        d["native_tempo_ok"] = tempo_hit(d["native_tempo"], ref["tempo"])
    reopened = prediction(score.get("reopened"), raw)
    replay, saved_bars, saved_meters = to_music(reopened, dur)
    for stage, data, notes, starts, signatures in [
        ("tab", tab, pred, bars, meters),
        ("reopened", reopened, replay, saved_bars, saved_meters),
    ]:
        summary, lines, tracks = score_timeline(
            data, dur, ref, notes, starts, signatures
        )
        if stage == "tab":
            d.update(summary)
        else:
            d.update(
                {"reopened_" + k.removeprefix("tab_"): v for k, v in summary.items()}
            )
        if detailed is not None:
            for k, rows in (("barlines", lines), ("tracks", tracks)):
                detailed[k].extend({"stage": stage, **row} for row in rows)
    d.update(timeline_changes(pred, replay))
    d["reopen_error"] = score.get("reopenError", "" if reopened else "missing")
    if "chords" in ref:
        for name, s in [("native", raw), ("app", score)]:
            d[name + "_chord_accuracy"] = interval_accuracy(
                ref["chords"],
                [(x["start"], x["end"], x["chord"]) for x in s.get("segments", [])],
                dur,
                chord_key,
            )
    if "technique" in ref:
        ac = score.get("accompaniment") or {}
        d["attack_kind_recall"] = gesture_recall(truth, pred, ref["technique"])
        d["technique_accuracy"] = interval_accuracy(
            ref["technique"],
            [(x["start"], x["end"], x["kind"]) for x in ac.get("sections", [])],
            dur,
        )
    slices = []
    for start, end, name in ref.get(
        "sections",
        [
            (0, dur * 0.25, "first_25pct"),
            (dur * 0.25, dur * 0.75, "middle_50pct"),
            (dur * 0.75, dur + 0.001, "last_25pct"),
        ],
    ):

        def take(xs, start=start, end=end):
            return [n for n in xs if start <= n[0] < end]

        a, b = take(truth), take(pred)
        part = {
            "section": name,
            "from_s": start,
            "to_s": min(end, dur),
            "reference_notes": len(a),
            **note_stats(a, b),
            **{
                "reopened_" + k: v
                for k, v in note_stats(a, take(replay, start, end)).items()
            },
        }
        if "technique" in ref:
            tr = [
                (max(start, x), min(end, y), z)
                for x, y, z in ref["technique"]
                if x < end and y > start
            ]
            part["attack_kind_recall"] = gesture_recall(a, b, tr)
            part["technique_accuracy"] = interval_accuracy(
                tr,
                [(x["start"], x["end"], x["kind"]) for x in ac.get("sections", [])],
                dur,
            )
        slices.append(part)
    return d, slices


def write(path, rows):
    cols = list(dict.fromkeys(k for row in rows for k in row))
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        for r in rows:
            w.writerow(
                {k: round(v, 7) if isinstance(v, float) else v for k, v in r.items()}
            )


def main():
    a = argparse.ArgumentParser()
    a.add_argument("dir", type=Path)
    a.add_argument("--split", choices=["train", "test", "all"], default="train")
    a.add_argument("--dataset")
    a.add_argument("--partial", action="store_true")
    a.add_argument("--slakh", type=Path, help="Run the separate frozen Slakh file list")
    args = a.parse_args()
    out = args.dir
    if args.slakh:
        meta = {}
        items = [(r["id"], "test", "Slakh") for r in manifest()]
    else:
        with open("gaps.tsv", encoding="utf-8") as metadata:
            meta = {r["id"]: r for r in csv.DictReader(metadata, delimiter="\t")}
        items = tasks()
    diagnostics = {"barlines": [], "tracks": []}
    rows = []
    parts = []
    for key, split, ds in items:
        if args.split not in ("all", split) or args.dataset and ds != args.dataset:
            continue
        file = out / "raw" / (key + ".json")
        score = out / "scores" / (key + ".json")
        if args.partial and (not file.is_file() or not score.is_file()):
            continue
        ref = (
            json.loads((args.slakh / "references" / (key + ".json")).read_bytes())
            if args.slakh
            else reference(key, ds)
        )
        info = {
            "dataset": ds,
            "split": split,
            "id": key,
            "title": meta.get(key, {}).get("title", key),
        }
        # A missing result never removes a labelled file from the full run.
        if file.exists():
            raw = json.loads(file.read_bytes())
        else:
            folder = {
                "GuitarSet": "gset",
                "Slakh": args.slakh,
                "GAPS": "gaps",
                "EGSet12": "electric",
                "synth": "synth",
            }[ds]
            raw = {"duration": (Path(folder) / (key + ".pcm")).stat().st_size / 32000}
            info["missing_native"] = 1
        inferred = json.loads(score.read_bytes()) if score.exists() else {}
        if not score.exists():
            info["missing_score"] = 1
        details = {"barlines": [], "tracks": []}
        d, slices = compute(key, ds, raw, inferred, ref, details)
        for name, batch in details.items():
            diagnostics[name].extend({**info, **row} for row in batch)
        rows.append({**info, **d})
        parts.extend({**info, **part} for part in slices)
    write(out / (args.split + ".csv"), rows)
    write(out / (args.split + "-sections.csv"), parts)
    for name, detail in diagnostics.items():
        write(out / (args.split + "-" + name + ".csv"), detail)
    summaries = []
    for ds, split in sorted({(i["dataset"], i["split"]) for i in rows}):
        group = [r for r in rows if (r["dataset"], r["split"]) == (ds, split)]
        d = {
            "dataset": ds,
            "split": split,
            "count": len(group),
            "seconds": sum(r["seconds"] for r in group),
            "notes": sum(r["reference_notes"] for r in group),
        }
        for k in [
            "tab_exists",
            "bar_f1",
            "bar_exact",
            "bar_all_correct",
            "bar_precision",
            "bar_recall",
            "track_exact",
            "track_f1",
            "track_recall",
            "track_precision",
            "native_duration_recall",
            "tab_duration_recall",
            "tab_physical_duration_recall",
            "reopened_precision",
            "reopened_recall",
            "reopened_f1",
            "reopened_tempo_ok",
            "reopened_meter_accuracy",
            "reopened_bar_f1",
            "reopened_bar_exact",
            "reopen_timing_exact",
            "native_precision",
            "native_recall",
            "native_f1",
            "native_release_recall",
            "native_release_given_hit",
            "tab_precision",
            "tab_recall",
            "tab_f1",
            "tab_release_recall",
            "tab_release_given_hit",
            "tab_notated_duration_recall",
            "measured_release_recall",
            "native_tempo_ok",
            "tab_tempo_ok",
            "meter_accuracy",
            "native_chord_accuracy",
            "app_chord_accuracy",
            "technique_accuracy",
            "attack_kind_recall",
        ]:
            v = [r[k] for r in group if k in r]
            if v:
                d[k] = statistics.mean(v)
                if len(v) != len(group):
                    d[k + "_n"] = len(v)
        for k in [
            "tab_missed",
            "tab_extra",
            "native_missed",
            "native_extra",
            "reopened_missed",
            "reopened_extra",
            "reference_bars",
            "bar_matches",
            "bar_missed",
            "bar_extra",
            "reference_tracks",
            "tab_tracks",
            "track_matches",
            "reopen_changed_notes",
        ]:
            values = [r[k] for r in group if k in r]
            if values:
                d[k] = sum(values)
        summaries.append(d)
        print(
            ds,
            split,
            len(group),
            {k: round(v, 4) for k, v in d.items() if isinstance(v, float)},
        )
    write(out / (args.split + "-summary.csv"), summaries)


if __name__ == "__main__":
    main()
