"""Check independent centre/side picking through import, SQLite save and reopen.

Synthetic source evidence exercises part routing, not native source separation.
Each part must keep exactly the score it produces in isolation.
"""
import json
from pathlib import Path
import subprocess


def packet(rows):
    return {
        "engine": "chroma-v2", "segments": [], "duration": 18, "tempo": 120,
        "noteEventsVersion": 1, "noteEvents": [n for n, _ in rows],
        "rhythmGrid": {"bars": [
            {"numerator": 3, "denominator": 4,
             "beats": [i * 1.5 + b * .5 for b in range(4)]}
            for i in range(12)
        ]},
        "sourceEvidence": {"version": 1, "masks": [[80, 50, 0, 0] for _ in rows]},
        "separation": {"version": 1, "route": 3,
                       "events": [[4, 2, 2, 85, 3, 4, pan] for _, pan in rows]},
    }


def main():
    rows = []
    for part, pan in enumerate([0, 78]):
        for i in range(18):
            start = i * .8 + part * .14
            rows.append(({
                "start": start, "end": start + .78,
                "midi": 41 + i % 5 + part * 7,
                "noteEvidence": .82, "onsetEvidence": .84,
            }, pan))
    rows.sort(key=lambda row: row[0]["start"])
    inputs = [packet(rows), *[packet([r for r in rows if r[1] == pan])
                             for pan in [0, 78]]]
    root = Path(__file__).resolve().parents[2]
    run = subprocess.run(
        ["node", str(root / "scripts/recognition-benchmark/score.cjs"), str(root)],
        input="\n".join(map(json.dumps, inputs)) + "\n",
        capture_output=True, text=True, check=True, cwd=root, timeout=60,
    )
    scores = [json.loads(line) for line in run.stdout.splitlines()]
    assert len(scores) == 3
    assert all(s["tab"] == s["reopened"] for s in scores), "Save/reopen changed score"
    mixed = scores[0]["tab"]
    parts = [mixed, *mixed.get("tracks", [])]
    assert len(parts) == 2, "Centre and side picking were combined"
    for part, solo in zip(parts, scores[1:]):
        assert part["notes"] == solo["tab"]["notes"], "Other part changed notes or durations"
        assert part["grid"] == solo["tab"]["grid"], "Part changed the shared clock"
    print(json.dumps({"parts": len(parts), "save_reopen_equal": True,
                      "notes_durations_equal_to_solo": True, "shared_meter": "3/4"}))


if __name__ == "__main__":
    main()
