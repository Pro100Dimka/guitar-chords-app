"""Batch import full songs with the mobile Rust core and app tablature code."""
import argparse
from hashlib import file_digest
import importlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic

import numpy as np
from scipy.signal import lfilter

SCRIPTS = Path(__file__).resolve().parent
RATE = 16000
ATTACK_TOLERANCE = .050
CHORD_TOLERANCE = .100
DURATION_TOLERANCE = .050


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write_json(path, value):
    with path.open("x", encoding="utf-8") as output:
        json.dump(value, output, ensure_ascii=False, indent=2)


def lowpass(samples, frequency):
    alpha = -np.expm1(-2 * np.pi * frequency / RATE)
    return lfilter([alpha], [1, alpha - 1], samples, axis=0)


def band(samples, cutoff):
    return lowpass(samples - lowpass(samples, 125), cutoff)


def decode(audio, library, ffmpeg, ffprobe, stereo):
    if not stereo:
        return importlib.import_module("analyze-local-song").analyze(audio, library, ffmpeg)
    # Desktop approximation of the iOS input adapter. FFmpeg resamples before
    # filtering, while iOS filters at the original sample rate.
    streams = json.loads(subprocess.check_output([
        ffprobe, "-v", "error", "-select_streams", "a:0",
        "-show_entries", "stream=channels", "-of", "json", str(audio)
    ]))["streams"]
    if not streams:
        raise ValueError("No audio stream")
    channels = streams[0]["channels"]
    if channels != 2:
        return decode(audio, library, ffmpeg, ffprobe, False)
    samples = np.frombuffer(subprocess.check_output([
        ffmpeg, "-nostdin", "-v", "error", "-i", str(audio), "-map", "0:a:0",
        "-t", "901", "-ar", str(RATE), "-f", "f32le", "pipe:1"
    ]), dtype="<f4").reshape(-1, 2)
    analyze_pcm = importlib.import_module("analyze-local-song").analyze_pcm

    def analyze(signal, filtered=False):
        pcm = np.clip(np.rint(signal * 32768), -32768, 32767).astype("<i2")
        return analyze_pcm(pcm.tobytes(), library, filtered=filtered)

    result = analyze(samples.mean(axis=1))
    side = (samples[:, 0] - samples[:, 1]) * .5
    side -= lowpass(side, 140)
    if np.max(np.abs(side)) < .005:
        return result
    ratios = []
    for probe in range(5):
        start = len(samples) * probe // 5
        power = np.square(band(samples[start:start + 4 * RATE], 500)).sum(axis=0) + 1e-6
        ratios.append(power[1] / power[0])
    result["stereoNoteEvidence"] = analyze(side)
    if len(samples) >= 25 * RATE and ratios[0] >= 1.7 and sum(ratio >= 1.32 for ratio in ratios) >= 3:
        result["pannedChannelNoteEvidence"] = analyze(band(samples[:, 1], 4300))
    elif len(samples) >= 25 * RATE and ratios[0] <= 1 / 1.7 and sum(ratio <= 1 / 1.32 for ratio in ratios) >= 3:
        result["pannedChannelNoteEvidence"] = analyze(band(samples[:, 0], 4300))
    else:
        result["filteredStereoNoteEvidence"] = analyze(side, True)
    return result


def sha256(path):
    with path.open("rb") as source:
        return file_digest(source, "sha256").hexdigest()


def match(expected, observed, tolerance, timestamp):
    """Pair sorted time series one-to-one, maximizing the number of matches."""
    i = j = 0
    pairs = []
    while i < len(expected) and j < len(observed):
        delta = timestamp(observed[j]) - timestamp(expected[i])
        if delta < -tolerance:
            j += 1
        elif delta > tolerance:
            i += 1
        else:
            pairs.append((expected[i], observed[j], delta))
            i += 1
            j += 1
    return pairs


def counts(expected, observed, pairs):
    return {
        "matched": len(pairs),
        "missed": len(expected) - len(pairs),
        "extra": len(observed) - len(pairs),
        "meanAbsoluteTimingError": (
            sum(abs(delta) for _, _, delta in pairs) / len(pairs) if pairs else None
        )
    }


def score(result, region):
    start, end = region["start"], region["end"]
    events = sorted(result["events"], key=lambda item: item["time"])
    observed = [event for event in events if start <= event["time"] < end]
    metrics = {"hasTablature": "tablature" in result, "attacks": len(observed)}
    if "attacks" in region:
        expected = sorted(region["attacks"], key=lambda item: item["time"])
        pairs = match(expected, observed, ATTACK_TOLERANCE, lambda item: item["time"])
        metrics["attackScore"] = counts(expected, observed, pairs)
        matched_reference = {id(target) for target, _, _ in pairs}
        matched_output = {id(actual) for _, actual, _ in pairs}
        metrics["missedAttacks"] = [target for target in expected if id(target) not in matched_reference]
        metrics["extraAttacks"] = [actual for actual in observed if id(actual) not in matched_output]
        metrics["pairedAttacks"] = [
            {"expected": target, "observed": actual, "timingError": delta}
            for target, actual, delta in pairs
        ]
        if all("notes" in attack for attack in expected):
            reference_notes = sorted(
                [(note.get("sourceOnset", event["time"]), note)
                 for event in expected for note in event["notes"]],
                key=lambda item: item[0]
            )
            predicted_notes = [(event["time"], note) for event in observed for note in event["notes"]]
            for name, key in (("pitchClassScore", lambda note: note["midi"] % 12),
                              ("pitchScore", lambda note: note["midi"])):
                note_pairs = []
                for pitch in {key(note) for _, note in reference_notes}:
                    note_pairs.extend(match(
                        [item for item in reference_notes if key(item[1]) == pitch],
                        [item for item in predicted_notes if key(item[1]) == pitch],
                        ATTACK_TOLERANCE, lambda item: item[0]
                    ))
                metrics[name] = counts(reference_notes, predicted_notes, note_pairs)
            metrics["exactVoicings"] = sum(
                sorted(note["midi"] for note in target["notes"]) ==
                sorted(note["midi"] for note in actual["notes"])
                for target, actual, _ in pairs
            )
            duration_errors = [abs(target[1]["duration"] - actual[1]["duration"])
                               for target, actual, _ in note_pairs
                               if "duration" in target[1]]
            fingerings = [(target[1], actual[1]) for target, actual, _ in note_pairs
                          if "string" in target[1] and "fret" in target[1]]
            if fingerings:
                metrics["fingeringScore"] = {
                    "compared": len(fingerings),
                    "matched": sum((target["string"], target["fret"]) ==
                                   (actual["string"], actual["fret"])
                                   for target, actual in fingerings)
                }
            if duration_errors:
                metrics["durationScore"] = {
                    "compared": len(duration_errors),
                    "withinTolerance": sum(error <= DURATION_TOLERANCE for error in duration_errors),
                    "meanAbsoluteError": sum(duration_errors) / len(duration_errors)
                }
    if "rests" in region:
        metrics["restsWithNotes"] = sum(
            any(event["time"] < rest["end"] and
                any(event["time"] + note["duration"] > rest["start"] for note in event["notes"])
                for event in events) for rest in region["rests"]
        )
    if "chordChanges" in region:
        changes = []
        previous = None
        for segment in result["segments"]:
            if segment["chord"] != previous and start <= segment["start"] < end:
                changes.append({"time": segment["start"], "chord": segment["chord"]})
            previous = segment["chord"]
        expected = sorted(region["chordChanges"], key=lambda item: item["time"])
        pairs = []
        for chord in {item["chord"] for item in expected}:
            pairs.extend(match([item for item in expected if item["chord"] == chord],
                               [item for item in changes if item["chord"] == chord],
                               CHORD_TOLERANCE, lambda item: item["time"]))
        metrics["chordChanges"] = counts(expected, changes, pairs)
    return metrics


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--library", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--ffprobe", default="ffprobe")
    parser.add_argument("--mono", action="store_true")
    parser.add_argument("--vocal-model", type=Path,
                        help="Measure note recognition after local vocal removal without changing the rhythm input")
    parser.add_argument("--baseline", type=Path)
    args = parser.parse_args()
    if args.vocal_model and not args.vocal_model.is_file():
        parser.error("Vocal separation model not found")
    tracks = read_json(args.manifest)
    ids = [track["id"] for track in tracks]
    if len(set(ids)) != len(ids) or any(not key.isascii() or not key.replace("-", "").isalnum() for key in ids):
        parser.error("Track IDs must be unique ASCII letters, digits or hyphens")
    args.output.mkdir(parents=True, exist_ok=False)
    write_json(args.output / "run.json", {
        "librarySha256": sha256(args.library),
        "manifestSha256": sha256(args.manifest),
        "inputAdapter": "desktop mono" if args.mono else "desktop approximation of iOS stereo",
        **({"vocalModelSha256": sha256(args.vocal_model)} if args.vocal_model else {}),
        "tolerancesSeconds": {
            "attack": ATTACK_TOLERANCE,
            "chordChange": CHORD_TOLERANCE,
            "noteDuration": DURATION_TOLERANCE
        }
    })
    previous_report = args.baseline / "report.json" if args.baseline else None
    baseline_rows = ({row["id"]: row for row in read_json(previous_report)}
                     if previous_report and previous_report.is_file() else {})
    report = []
    for track in tracks:
        key = track["id"]
        audio = args.manifest.parent / track["audio"]
        row = {"id": key, "group": track["group"]}
        report.append(row)
        try:
            row["audioSha256"] = sha256(audio)
            if row["audioSha256"].lower() != track["sha256"].lower():
                raise ValueError("Source audio checksum mismatch")
            started = monotonic()
            raw = decode(audio, args.library, args.ffmpeg, args.ffprobe, not args.mono)
            if args.vocal_model:
                from separate_guitar import separate_guitar

                with TemporaryDirectory(prefix="vocal-audit-", dir=args.output) as work:
                    cleaned = Path(work) / "without-vocals.wav"
                    separate_guitar(audio, args.vocal_model, cleaned, args.ffmpeg, without_vocals=True)
                    raw["noteEvidenceWithoutVocals"] = decode(
                        cleaned, args.library, args.ffmpeg, args.ffprobe, False
                    )
            row["desktopNativeSeconds"] = round(monotonic() - started, 3)
            row["duration"] = raw["duration"]
            row["noteCoverageEnd"] = raw.get("noteEventsCoverageEnd")
            row["noteEventsTruncated"] = raw.get("noteEventsTruncated")
            native = args.output / f"{key}.native.json"
            imported = args.output / f"{key}.app.json"
            write_json(native, raw)
            subprocess.run(["node", str(SCRIPTS / "import-guitar-audit.cjs"),
                            str(native), str(imported)], check=True, timeout=120)
            result = read_json(imported)
            row["desktopAppSeconds"] = result["elapsedSeconds"]
            row["attacks"] = len(result["events"])
            row["hasTablature"] = "tablature" in result
            before = None
            if args.baseline:
                before = read_json(args.baseline / f"{key}.app.json")
                row["beforeAttacks"] = len(before["events"])
                row["beforeAppSeconds"] = before["elapsedSeconds"]
                row["beforeHasTablature"] = "tablature" in before
                row["beforeDesktopNativeSeconds"] = baseline_rows.get(key, {}).get("desktopNativeSeconds")
            regions = (read_json(args.manifest.parent / track["annotations"])
                       if "annotations" in track else [])
            for index, name in enumerate(("beginning", "middle", "ending")):
                regions.append({"name": name, "group": track["group"],
                                "start": result["duration"] * index / 3,
                                "end": result["duration"] * (index + 1) / 3})
            row["regions"] = [{
                "name": region["name"], "group": region["group"],
                "start": region["start"], "end": region["end"],
                "annotated": any(key in region for key in ("attacks", "rests", "chordChanges")),
                "after" if before is not None else "current": score(result, region),
                **({"before": score(before, region)} if before is not None else {})
            } for region in regions]
            if result["events"]:
                started = monotonic()
                subprocess.run([sys.executable, str(SCRIPTS / "render-song-preview.py"),
                                str(imported), "--output", str(args.output / f"{key}.mp3"),
                                "--ffmpeg", args.ffmpeg], check=True, timeout=180)
                row["desktopRenderSeconds"] = round(monotonic() - started, 3)
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
            row["error"] = str(error)
    write_json(args.output / "report.json", report)
    return int(any("error" in row for row in report))


if __name__ == "__main__":
    sys.exit(main())
