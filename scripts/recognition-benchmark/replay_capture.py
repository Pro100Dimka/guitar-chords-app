"""Replay one device diagnostic capture through import, save, and reopen.

This establishes parity from captured native JSON onward, not decoder parity.
No reference, tempo, tuning, or score hints are passed to the import process.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess

from compare_frozen_score import evaluate


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def source_digest(root):
    files = subprocess.check_output(["git", "ls-files", "src"], cwd=root, text=True).splitlines()
    result = hashlib.sha256()
    for name in sorted(files):
        result.update(name.encode())
        result.update((root / name).read_bytes())
    return result.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--capture", type=Path, required=True)
    parser.add_argument("--baseline", required=True, help="Git revision of the captured JS bundle")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--reference", type=Path)
    parser.add_argument("--alignment", type=Path)
    args = parser.parse_args()
    if bool(args.reference) != bool(args.alignment):
        parser.error("Reference and frozen alignment must be supplied together")
    root = Path(__file__).resolve().parents[2]
    revision = subprocess.check_output(["git", "rev-parse", args.baseline], cwd=root, text=True).strip()
    manifest = json.loads((args.capture / "manifest.json").read_text())
    if manifest["status"] != "complete" or manifest["errors"]:
        parser.error("Capture must be complete, without failed diagnostic writes")
    stages = {row["stage"]: args.capture / row["file"] for row in manifest["stages"]}
    raw = stages["native"].read_text()
    captured = json.loads(stages["final-tablature"].read_text())
    args.output.mkdir(parents=True, exist_ok=True)
    frozen_source = source_digest(root)
    scores = {}
    for label in ["before", "after"]:
        env = os.environ.copy()
        env.pop("FREETUNE_BASELINE_REVISION", None)
        env.pop("FREETUNE_TRACE_DIRECTORY", None)
        if label == "before":
            env["FREETUNE_BASELINE_REVISION"] = revision
        else:
            env["FREETUNE_TRACE_DIRECTORY"] = str(args.output.resolve() / "trace")
        run = subprocess.run(["node", str(root / "scripts/recognition-benchmark/score.cjs"), str(root)],
                             input=raw + "\n", text=True, capture_output=True, env=env,
                             check=True, timeout=180)
        lines = run.stdout.splitlines()
        if len(lines) != 1:
            raise RuntimeError("Expected exactly one import result")
        score = json.loads(lines[0])
        if score["tab"] != score["reopened"]:
            raise RuntimeError(label + " changed after save and reopen")
        scores[label] = score["reopened"]
        (args.output / (label + ".json")).write_text(lines[0], encoding="utf-8")
    if frozen_source != source_digest(root):
        raise RuntimeError("Application source changed during replay")
    if scores["before"] != captured:
        raise RuntimeError("Historical replay differs from device capture; parity not established")
    report = {"baseline_revision": revision, "source_sha256": frozen_source,
              "native_sha256": digest(stages["native"]), "baseline_matches_device": True,
              "saved_reopened_equal": True, "parity_starts_at": "captured native JSON"}
    if args.reference:
        alignment = json.loads(args.alignment.read_text())
        if digest(args.reference) != alignment["aligned_reference_sha256"]:
            raise RuntimeError("Frozen reference checksum changed")
        if report["native_sha256"] != alignment["native_baseline_sha256"]:
            raise RuntimeError("Alignment belongs to a different native capture")
        report["comparison"] = evaluate(json.loads(args.reference.read_text()), scores["before"],
                                        scores["after"], json.loads(raw)["duration"],
                                        set(alignment["validated_bar_indices"]))
        report["alignment"] = alignment
    (args.output / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({key: value for key, value in report.items() if key not in ["comparison", "alignment"]}))


if __name__ == "__main__":
    main()
