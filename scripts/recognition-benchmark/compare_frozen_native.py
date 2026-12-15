"""Supplementary raw-note evaluation against frozen independently aligned labels.

This tool only reads completed recognition outputs. It does not estimate an
alignment, modify notes, or replace the existing full-corpus / score benchmark.
"""
import argparse
import bisect
from collections import Counter, defaultdict
import hashlib
import json
import math
from pathlib import Path

from score_metrics import match


UNASSIGNED = "__unassigned__"
EPS = 1e-9


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_json(path):
    data = path.read_bytes()
    return json.loads(data), hashlib.sha256(data).hexdigest()


def number(value, label):
    require(type(value) in (int, float) and math.isfinite(value),
            f"{label}: expected a finite number")
    return float(value)


def event_rows(notes, label, *, native):
    require(isinstance(notes, list), f"{label}: missing note array")
    result = []
    for i, obj in enumerate(notes):
        if isinstance(obj, dict):
            start, end, midi = obj.get("start"), obj.get("end"), obj.get("midi")
        elif isinstance(obj, list) and len(obj) >= 3 and not native:
            start, end, midi = obj[:3]
        else:
            raise ValueError(f"{label} note {i}: expected start/end/midi")
        start = number(start, f"{label} note {i} start")
        require(start >= 0, f"{label} note {i}: negative attack")
        require(type(midi) is int and 0 <= midi <= 127,
                f"{label} note {i}: invalid MIDI")
        # Onset-only labels may omit a release. Native events must have a
        # real interval. Do not interpret inferred end values as release truth.
        end = start if end is None and not native else number(end, f"{label} note {i} end")
        require(end > start if native else end >= start,
                f"{label} note {i}: invalid interval")
        result.append((start, end, midi, i))
    return result


def clock(points):
    """Interpolate a previously supplied map; never extrapolate or fit."""
    if points is None:
        return lambda t: t
    require(isinstance(points, list) and len(points) >= 2,
            "a time map needs at least two points")
    require(all(isinstance(k, list) and len(k) == 2 for k in points),
            "time-map knots must be [reference_seconds, recording_seconds]")
    x = [number(k[0], "reference time-map coordinate") for k in points]
    y = [number(k[1], "recording time-map coordinate") for k in points]
    require(x[0] >= 0 and y[0] >= 0 and
            all(a < b for a, b in zip(x, x[1:])) and
            all(a < b for a, b in zip(y, y[1:])),
            "time map must be nonnegative and strictly increasing in both axes")

    def apply(t):
        require(x[0] - EPS <= t <= x[-1] + EPS,
                f"time map does not cover reference time {t}")
        if t <= x[0]:
            return y[0]
        if t >= x[-1]:
            return y[-1]
        i = bisect.bisect_right(x, t) - 1
        return y[i] + (y[i + 1] - y[i]) * (t - x[i]) / (x[i + 1] - x[i])
    return apply


def aligned_reference(reference, points, duration):
    rows = event_rows(reference.get("notes"), "reference", native=False)
    transform = clock(points)
    # This is onset evaluation, so the supplied map needs to cover attacks
    # and section boundaries (not necessarily the end of a ringing string).
    rows = [(t, t, r[2], r[3]) for r in rows for t in (transform(r[0]),)]
    require(all(r[0] < duration for r in rows),
            "aligned reference attack outside recorded duration")
    sections = reference.get("sections", [])
    require(isinstance(sections, list), "reference sections must be a list")
    aligned = []
    seen = {UNASSIGNED}
    for i, row in enumerate(sections):
        require(isinstance(row, dict), f"section {i}: expected object")
        name = row.get("name")
        require(isinstance(name, str) and name and name not in seen,
                f"section {i}: section name missing, reserved or duplicated")
        seen.add(name)
        start = transform(number(row.get("start"), f"section {name} start"))
        end = transform(number(row.get("end"), f"section {name} end"))
        require(0 <= start < end <= duration + EPS, f"section {name}: bad bounds")
        aligned.append((start, end, name))
    aligned.sort()
    require(all(a[1] <= b[0] + EPS for a, b in zip(aligned, aligned[1:])),
            "overlapping sections are not supported")
    return rows, aligned


def native_rows(packet, duration):
    require(isinstance(packet, dict), "native input must be a JSON object")
    require(packet.get("noteEventsTruncated", False) is False,
            "native output reports truncated events")
    reported = packet.get("duration")
    coverage = packet.get("noteEventsCoverageEnd")
    for field, value in [("duration", reported), ("noteEventsCoverageEnd", coverage)]:
        if value is not None:
            require(abs(number(value, field) - duration) <= .001,
                    f"native {field} differs from the frozen recording duration")
    rows = event_rows(packet.get("noteEvents"), "native", native=True)
    require(all(r[0] < duration and r[1] <= duration + .001 for r in rows),
            "native event outside frozen duration")
    return rows, {"duration_declared": reported is not None,
                  "coverage_declared": coverage is not None,
                  "truncation_declared": "noteEventsTruncated" in packet}


def statistics(tp, fp, fn):
    refs, predictions = tp + fn, tp + fp
    return {"reference_notes": refs, "predicted": predictions, "matches": tp,
            "missed": fn, "extra": fp,
            "precision": tp / predictions if predictions else None,
            "recall": tp / refs if refs else None,
            "f1": 2 * tp / (refs + predictions) if refs + predictions else None}


def metrics(reference, predicted, sections, tolerance):
    starts = [s[0] for s in sections]

    def part(t):
        i = bisect.bisect_right(starts, t) - 1
        return sections[i][2] if i >= 0 and t < sections[i][1] else UNASSIGNED

    # Existing official benchmark matches chronological windows per MIDI;
    # extra index preserves duplicate identities without collapsing tuples.
    pairs = list(match(reference, predicted, tolerance))
    hits = {r[3]: p[3] for r, p in pairs}
    hit_preds = set(hits.values())
    require(len(pairs) == len(hits) == len(hit_preds), "non-unique match")
    counts = {s[2]: [0, 0, 0] for s in sections}
    counts[UNASSIGNED] = [0, 0, 0]
    missing, extras = [], []
    ref_section = {}
    for r in reference:
        name = part(r[0])
        ref_section[r[3]] = name
        counts[name][0 if r[3] in hits else 2] += 1
        if r[3] not in hits:
            missing.append({"index": r[3], "start": r[0], "midi": r[2], "section": name})
    same = defaultdict(list)
    for r in sorted(reference):
        same[r[2]].append(r[0])
    for p in predicted:
        if p[3] in hit_preds:
            continue
        name = part(p[0])
        counts[name][1] += 1
        times = same[p[2]]
        i = bisect.bisect_left(times, p[0] - tolerance)
        competes = i < len(times) and times[i] <= p[0] + tolerance
        extras.append({"index": p[3], "start": p[0], "end": p[1],
                       "midi": p[2], "section": name,
                       "same_pitch_reference_within_tolerance": competes})
    duplicates = Counter(p[:3] for p in predicted)
    duplicate_rows = [{"start": p[0], "end": p[1], "midi": p[2], "count": n}
                      for p, n in sorted(duplicates.items()) if n > 1]
    total = statistics(len(pairs), len(extras), len(missing))
    require(sum(x[0] for x in counts.values()) == total["matches"] and
            sum(x[1] for x in counts.values()) == total["extra"] and
            sum(x[2] for x in counts.values()) == total["missed"],
            "section accounting drift")
    return {"total": total, "sections": {k: statistics(*v) for k, v in counts.items()},
            "missing_reference": missing, "unmatched_predictions": extras,
            "competing_same_pitch_extras": sum(e["same_pitch_reference_within_tolerance"] for e in extras),
            "exact_duplicate_predictions": duplicate_rows,
            "matched_reference_indices": sorted(hits),
            "reference_section": ref_section}


def comparison(reference, before, after, sections, tolerance):
    old, new = (metrics(reference, rows, sections, tolerance) for rows in (before, after))
    removed = sorted(set(old["matched_reference_indices"]) - set(new["matched_reference_indices"]))
    recovered = sorted(set(new["matched_reference_indices"]) - set(old["matched_reference_indices"]))
    regressions = []
    for name, a, b in [("total", old["total"], new["total"])] + [
        (f"section:{k}", old["sections"][k], new["sections"][k]) for k in old["sections"]
    ]:
        for key in ["extra", "missed"]:
            if b[key] > a[key]:
                regressions.append({"scope": name, "metric": key, "before": a[key], "after": b[key]})
    # A recovered attack can offset a lost correct attack in counts; expose
    # this separately, since restoration/removal trades must be reviewed.
    # The strict gate protects per-section counts, not ambiguous identities
    # when same-MIDI windows overlap.
    return {"before": old, "after": new,
            "aligned_boundaries": [{"start": a, "end": b, "name": n} for a, b, n in sections],
            "previously_matched_reference_indices_lost": removed,
            "previously_missed_reference_indices_recovered": recovered,
            "regressions": regressions}


def aggregate(song_rows, key):
    result = []
    for version in ("before", "after"):
        rows = [s["variants"]["primary"][version]["total"] for s in song_rows]
        result.append(statistics(*(sum(r[k] for r in rows) for k in ("matches", "extra", "missed"))))
    before, after = result
    return {"group": key, "recordings": len(song_rows), "before": before, "after": after,
            "regressed": any(after[k] > before[k] for k in ("missed", "extra"))}


def run(manifest_path, *, require_holdout=False, require_coverage=False):
    manifest, digest = read_json(manifest_path)
    require(isinstance(manifest, dict) and manifest.get("schema_version") == 1,
            "unsupported manifest schema")
    tolerance_ms = number(manifest.get("tolerance_ms", 50), "tolerance_ms")
    require(0 < tolerance_ms <= 1000, "invalid tolerance")
    tolerance = tolerance_ms / 1000
    entries = manifest.get("songs")
    require(isinstance(entries, list) and entries, "manifest has no recordings")
    require(all(isinstance(e, dict) for e in entries), "song entries must be objects")
    ids = [e.get("id") for e in entries]
    require(all(isinstance(i, str) and i for i in ids) and
            len(set(ids)) == len(ids), "missing or duplicate song ID")
    splits = [e.get("split") for e in entries]
    require(all(s in ("train", "validation", "test", "holdout", "diagnostic") for s in splits),
            "invalid or absent split")
    held = {"test", "holdout"}
    require(not require_holdout or any(s in held for s in splits),
            "no held-out recordings")
    songs, failures = [], []
    base = manifest_path.parent
    for entry in entries:
        song_id = entry["id"]
        duration = number(entry.get("duration"), f"{song_id} duration")
        require(duration > 0, f"{song_id}: invalid duration")
        reference, reference_sha = read_json(base / entry["reference"])
        require(reference_sha == entry.get("reference_sha256"),
                f"{song_id}: frozen reference checksum mismatch")
        require(isinstance(reference, dict), f"{song_id}: reference must be an object")
        before_json, before_sha = read_json(base / entry["before"])
        after_json, after_sha = read_json(base / entry["after"])
        before, before_coverage = native_rows(before_json, duration)
        after, after_coverage = native_rows(after_json, duration)
        if require_coverage:
            require(all(before_coverage.values()) and all(after_coverage.values()),
                    f"{song_id}: explicit complete native coverage metadata required")
        # These points are supplied independently and protected by the
        # reference checksum; there is no search over offsets or time maps.
        maps = reference.get("time_maps", {"primary": None})
        require(isinstance(maps, dict) and "primary" in maps and
                all(isinstance(n, str) and n for n in maps),
                f"{song_id}: primary time map missing")
        variants = {}
        for name, points in sorted(maps.items()):
            aligned, sections = aligned_reference(reference, points, duration)
            result = comparison(aligned, before, after, sections, tolerance)
            variants[name] = result
            failures.extend({"song": song_id, "split": entry["split"],
                             "time_map": name, **r} for r in result["regressions"])
        songs.append({"id": song_id, "split": entry["split"], "duration": duration,
                      "input_sha256": {"reference": reference_sha,
                                       "before": before_sha, "after": after_sha},
                      "native_coverage": {"before": before_coverage, "after": after_coverage},
                      "variants": variants})
    groups = [aggregate(songs, "all")]
    for split in sorted(set(splits)):
        groups.append(aggregate([s for s in songs if s["split"] == split], split))
    if any(s in held for s in splits):
        groups.append(aggregate([s for s in songs if s["split"] in held], "held_out"))
    return {"schema_version": 1, "manifest_sha256": digest, "tolerance_ms": tolerance_ms,
            "gate": "No increase in missing or extra attacks in any song, section or supplied time map",
            "heldout_present": any(s in held for s in splits), "groups": groups,
            "passed": not failures and not any(g["regressed"] for g in groups),
            "failures": failures, "songs": songs}


def protect_inputs(manifest_path, output):
    manifest, _ = read_json(manifest_path)
    paths = [manifest_path]
    for entry in manifest["songs"]:
        paths.extend(manifest_path.parent / entry[key] for key in ("reference", "before", "after"))
    require(output.resolve() not in {p.resolve() for p in paths},
            "report may not overwrite a frozen input")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--require-holdout", action="store_true")
    parser.add_argument("--require-coverage", action="store_true")
    args = parser.parse_args()
    try:
        protect_inputs(args.manifest, args.output)
        report = run(args.manifest, require_holdout=args.require_holdout,
                     require_coverage=args.require_coverage)
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    except (OSError, ValueError, TypeError, KeyError) as err:
        parser.error(str(err))
    print(json.dumps({"passed": report["passed"], "groups": report["groups"],
                      "regressions": len(report["failures"])}, ensure_ascii=False))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
