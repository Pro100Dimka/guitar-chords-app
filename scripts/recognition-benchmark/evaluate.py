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
        "precision": n / max(1, len(pred)),
        "recall": n / max(1, len(ref)),
        "f1": 2 * n / max(1, len(pred) + len(ref)),
        "release_recall": offsets / max(1, len(ref)),
        "release_given_hit": offsets / max(1, n),
    }
    if ref and len(ref[0]) >= 4 and (not pred or len(pred[0]) >= 4):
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
        speed = track.get("sourceTempo", track["tempo"]) * 24 / 60
        grid = track.get("grid", [])
        if grid:
            ticks = []
            seconds = []
            for b in grid:
                beats = b["beats"]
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


def compute(key, ds, raw, score, ref):
    dur = raw["duration"]
    tab = prediction(score.get("tab"), raw)
    native = [(n["start"], n["end"], n["midi"]) for n in raw.get("noteEvents", [])]
    pred, bars, meters = to_music(tab, dur)
    truth = ref["notes"]

    def events(xs):
        return [(t, t, 0) for t in xs]

    d = {
        "seconds": dur,
        "reference_notes": len(truth),
        "tab_bars": len(bars),
        "tab_exists": int(bool(tab)),
    }
    if "bars" in ref:
        downbeats = len(list(match(events(ref["bars"]), events(bars), 0.07)))
        d.update(
            reference_bars=len(ref["bars"]),
            bar_f1=2 * downbeats / max(1, len(ref["bars"]) + len(bars)),
        )
    measured = [[x[0], x[0] + x[4], x[2]] for x in pred if x[4] is not None]
    if measured:
        d["measured_attacks"] = len(measured)
        d["measured_release_recall"] = note_stats(truth, measured)["release_recall"]
    for prefix, notes in [("native_", native), ("tab_", pred)]:
        d.update({prefix + k: v for k, v in note_stats(truth, notes).items()})
    if "meter" in ref or "meters" in ref:
        d["meter_accuracy"] = interval_accuracy(
            ref["meters"] if "meters" in ref else [(0, dur, ref["meter"])], meters, dur
        )
    if "tempo" in ref:
        d["reference_tempo"] = ref["tempo"]
        d["native_tempo"] = raw.get("tempo")
        d["tab_tempo"] = tab.get("tempo") if tab and not tab.get("unmetered") else None
        for source in ["native", "tab"]:
            d[source + "_tempo_ok"] = int(
                abs((d[source + "_tempo"] or 0) / ref["tempo"] - 1) <= 0.02
            )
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
    args = a.parse_args()
    out = args.dir
    with open("gaps.tsv", encoding="utf-8") as metadata:
        meta = {r["id"]: r for r in csv.DictReader(metadata, delimiter="\t")}
    rows = []
    parts = []
    for key, split, ds in tasks():
        if args.split not in ("all", split) or args.dataset and ds != args.dataset:
            continue
        file = out / "raw" / (key + ".json")
        score = out / "scores" / (key + ".json")
        if args.partial and (not file.is_file() or not score.is_file()):
            continue
        ref = reference(key, ds)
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
                "GAPS": "gaps",
                "EGSet12": "electric",
                "synth": "synth",
            }[ds]
            raw = {"duration": (Path(folder) / (key + ".pcm")).stat().st_size / 32000}
            info["missing_native"] = 1
        inferred = json.loads(score.read_bytes()) if score.exists() else {}
        if not score.exists():
            info["missing_score"] = 1
        d, slices = compute(key, ds, raw, inferred, ref)
        rows.append({**info, **d})
        parts.extend({**info, **part} for part in slices)
    write(out / (args.split + ".csv"), rows)
    write(out / (args.split + "-sections.csv"), parts)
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
