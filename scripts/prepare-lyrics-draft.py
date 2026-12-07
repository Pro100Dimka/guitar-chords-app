"""Assemble an explicitly selected ASR draft; no network or lyric corrections.

Retry ranges are review choices, not automatic quality detection. Keep raw API
responses separately. The audio hash prevents reusing lyrics for another song.
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path

spec = importlib.util.spec_from_file_location("groq_evaluation", Path(__file__).with_name("transcribe-song-groq.py"))
groq = importlib.util.module_from_spec(spec)
spec.loader.exec_module(groq)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path)
    parser.add_argument("--full", type=Path, required=True)
    parser.add_argument("--retry", nargs=3, action="append", default=[], metavar=("START", "END", "JSON"))
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    full = groq.validate_result(json.loads(args.full.read_text(encoding="utf-8")))
    duration = full["duration"]
    if not isinstance(duration, (int, float)) or not 1 <= duration <= 900:
        parser.error("Invalid duration")
    words = full["words"][:]
    ranges = []
    for start, end, filename in args.retry:
        start, end = float(start), float(end)
        if not 0 <= start < end <= duration or any(start < b and end > a for a, b in ranges):
            parser.error("Invalid or overlapping retry range")
        retry = groq.validate_result(json.loads(Path(filename).read_text(encoding="utf-8")))
        words = [w for w in words if not start <= w["start"] < end]
        for word in retry["words"]:
            if word["start"] >= end - start:
                continue
            words.append({**word, "start": start + word["start"], "end": min(end, start + word["end"])})
        ranges.append((start, end))
    with args.audio.open("rb") as audio:
        digest = hashlib.file_digest(audio, "sha256").hexdigest()
    draft = {
        "audioSha256": digest,
        "duration": duration,
        "words": sorted(words, key=lambda w: w["start"]),
        "review": {"required": True, "manualRangeSelection": bool(ranges), "retryRanges": ranges,
                   "manualLyricCorrections": False, "source": "Groq Whisper Large v3"}
    }
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(draft, output, ensure_ascii=False, indent=2)
    print(json.dumps({"words": len(words), "retryRanges": ranges, "output": str(args.output)}))


if __name__ == "__main__":
    main()
