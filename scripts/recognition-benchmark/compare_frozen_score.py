"""Compare finished scores against one frozen, checksummed reference timeline.

No alignment is fitted here. Reference and candidate data never enter inference.
Per-bar counts use the same global one-to-one assignments as whole-file counts.
"""
import argparse
import hashlib
import json
from pathlib import Path

from score_metrics import match, note_stats, to_music


def score(path):
    value = json.loads(path.read_text(encoding="utf-8"))
    return value.get("tab", value.get("tablature", value))


def events(tab, duration, acoustic):
    notes, _, _ = to_music(tab, duration)
    if not acoustic:
        return notes
    return [[n[7], n[7] + n[4], *n[2:]] for n in notes
            if n[7] is not None and n[4] is not None]


def assignments(reference, predicted):
    pairs = list(match(reference, predicted, .05))
    assert len({id(r) for r, _ in pairs}) == len(pairs)
    assert len({id(p) for _, p in pairs}) == len(pairs)
    return {id(r): p for r, p in pairs}


def compare(reference, before, after):
    old = assignments(reference, before)
    new = assignments(reference, after)
    old_duration = {id(r) for r in reference if id(r) in old
                    and abs(old[id(r)][3] - r[3]) <= 1 / 48 + 1e-9}
    new_duration = {id(r) for r in reference if id(r) in new
                    and abs(new[id(r)][3] - r[3]) <= 1 / 48 + 1e-9}
    old_stats, new_stats = note_stats(reference, before), note_stats(reference, after)
    return {
        "before": old_stats, "after": new_stats,
        "extra_reduction_net": old_stats["extra"] - new_stats["extra"],
        "previously_correct_notes_lost": len(old.keys() - new.keys()),
        "reference_notes_recovered": len(new.keys() - old.keys()),
        "written_durations_fixed_on_previously_matched_notes": len((new_duration - old_duration) & old.keys()),
        "previously_correct_written_durations_lost": len(old_duration - new_duration),
    }


def evaluate(reference, before_tab, after_tab, duration, validated_bars):
    notes, bars = reference["notes"], reference["bars"]
    before = events(before_tab, duration, False)
    after = events(after_tab, duration, False)
    old, new = assignments(notes, before), assignments(notes, after)
    rows = []
    old_extra = [n for n in before if id(n) not in {id(p) for p in old.values()}]
    new_extra = [n for n in after if id(n) not in {id(p) for p in new.values()}]
    for i, start in enumerate(bars):
        end = bars[i + 1] if i + 1 < len(bars) else duration
        ref = [n for n in notes if n[4] == i]
        # Include anticipated attacks at the bar boundary once, consistently.
        a = [old[id(r)] for r in ref if id(r) in old]
        b = [new[id(r)] for r in ref if id(r) in new]
        a += [n for n in old_extra if start - .05 <= n[0] < end - .05]
        b += [n for n in new_extra if start - .05 <= n[0] < end - .05]
        rows.append({
            "bar": i + 1, "alignment_validated": i in validated_bars,
            **compare(ref, a, b),
            "notes": [{
                "reference": r,
                "before": old.get(id(r)), "after": new.get(id(r))
            } for r in ref],
        })
    return {
        "global_alignment_validated": len(validated_bars) == len(bars),
        "written": compare(notes, before, after),
        "acoustic": compare(notes, events(before_tab, duration, True), events(after_tab, duration, True)),
        "bars": rows,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ["reference", "alignment", "before", "after", "output"]:
        parser.add_argument("--" + arg, type=Path, required=True)
    parser.add_argument("--duration", type=float, required=True)
    args = parser.parse_args()
    alignment = json.loads(args.alignment.read_text())
    reference_bytes = args.reference.read_bytes()
    digest = hashlib.sha256(reference_bytes).hexdigest()
    if digest != alignment["aligned_reference_sha256"]:
        parser.error("Frozen reference checksum changed; do not refit between versions")
    report = evaluate(json.loads(reference_bytes), score(args.before), score(args.after),
                      args.duration, set(alignment["validated_bar_indices"]))
    report["alignment"] = alignment
    report["input_sha256"] = {key: hashlib.sha256(getattr(args, key).read_bytes()).hexdigest()
                              for key in ["before", "after"]}
    args.output.write_text(json.dumps(report, indent=2))
    print(json.dumps({"written": report["written"], "global_alignment_validated": report["global_alignment_validated"]}))


if __name__ == "__main__":
    main()
