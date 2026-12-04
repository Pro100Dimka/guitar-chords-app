"""PC evaluation of hosted Whisper, without bundling model weights in FreeTune.

Default: dry run, no network. A real upload requires --allow-upload and a
GROQ_API_KEY environment variable. Never put this server key in the mobile app.
"""
import argparse
import json
import os
from pathlib import Path
import time
import urllib.error
import urllib.request
import uuid
import subprocess
import tempfile

ENDPOINT = "https://api.groq.com/openai/v1/audio/transcriptions"
MAX_BYTES = 25_000_000


def validate_result(value):
    if not isinstance(value, dict) or not isinstance(value.get("text"), str):
        raise ValueError("Invalid transcription response")
    if len(value["text"]) > 200000:
        raise ValueError("Transcription response too large")
    words = value.get("words")
    if not isinstance(words, list) or len(words) > 18000:
        raise ValueError("Word timestamps missing or oversized")
    for word in words:
        if not isinstance(word, dict) or not isinstance(word.get("word"), str):
            raise ValueError("Invalid word result")
        start, end = word.get("start"), word.get("end")
        if not all(isinstance(t, (int, float)) and not isinstance(t, bool) and 0 <= t <= 901 for t in (start, end)):
            raise ValueError("Invalid word timestamp")
        if end < start:
            raise ValueError("Invalid word interval")
        # Whisper can overlap adjacent decoder windows slightly. Preserve the
        # raw order/times for review; do not reject an otherwise valid response.
    return value


class TranscriptionQuota(Exception):
    pass


def transcribe_audio(audio, key, language=None):
    if not key or not audio.is_file() or not 1 <= audio.stat().st_size <= MAX_BYTES:
        raise ValueError("Missing key or invalid audio")
    boundary = "freetune-" + uuid.uuid4().hex
    parts = []
    fields = [("model", "whisper-large-v3"), ("response_format", "verbose_json"),
              ("timestamp_granularities[]", "word"), ("timestamp_granularities[]", "segment"), ("temperature", "0")]
    if language:
        fields.append(("language", language))
    for name, value in fields:
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
    suffix = audio.suffix.lower()
    if suffix not in [".mp3", ".wav", ".m4a", ".ogg", ".flac", ".mp4", ".webm"]:
        raise ValueError("Unsupported audio type")
    # A generic upload filename avoids forwarding artist/title metadata in the name.
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio{suffix}"\r\nContent-Type: application/octet-stream\r\n\r\n'.encode())
    parts.extend([audio.read_bytes(), f"\r\n--{boundary}--\r\n".encode()])
    request = urllib.request.Request(ENDPOINT, data=b"".join(parts), method="POST", headers={
        "Authorization": "Bearer " + key, "Content-Type": "multipart/form-data; boundary=" + boundary,
        "User-Agent": "FreeTune-Lyrics-Evaluation/1.0 (https://github.com/Pro100Dimka/guitar-chords-app)"})
    started = time.monotonic()
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            raw = response.read(8_000_001)
        if len(raw) > 8_000_000:
            raise ValueError("Transcription response too large")
        result = validate_result(json.loads(raw))
    except urllib.error.HTTPError as error:
        if error.code == 429:
            raise TranscriptionQuota("Groq free quota reached") from None
        raise RuntimeError(f"Groq HTTP {error.code}; no paid fallback") from None
    result["evaluation"] = {"provider": "Groq", "model": "whisper-large-v3", "elapsedSeconds": round(time.monotonic()-started, 3),
                            "initialPrompt": None, "manualCorrections": False}
    return result


def transcribe_song(audio, key, language=None):
    """Retry sparse leading decoder windows; never insert supplied/known lyrics."""
    result = transcribe_audio(audio, key, language)
    duration = result.get("duration", 0)
    words = result["words"][:]
    retried = []
    if 30 <= duration <= 900 and sum(w["start"] < 30 for w in words) < 3:
        with tempfile.TemporaryDirectory(prefix="freetune-asr-prefix-") as directory:
            for start in (0, 15):
                clip = Path(directory) / "prefix.wav"
                subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-ss", str(start),
                                "-i", str(audio), "-t", "15", "-ac", "1", "-ar", "16000", str(clip)],
                               check=True, capture_output=True, timeout=30)
                try:
                    retry = transcribe_audio(clip, key, language)
                except (TranscriptionQuota, RuntimeError, urllib.error.URLError):
                    break  # Keep the usable full pass; no paid fallback.
                evidence = retry.get("segments", [])
                # A few invented words over an instrumental intro must not win
                # merely because the full pass was silent. Still a review draft.
                if len(retry["words"]) < 7 or not evidence or any(
                    s.get("no_speech_prob", 1) > 0.5 or s.get("avg_logprob", -10) < -0.6 for s in evidence
                ): continue
                words = [w for w in words if not start <= w["start"] < start + 15]
                words.extend({**w, "start": start + w["start"], "end": min(start + 15, start + w["end"])}
                             for w in retry["words"] if w["start"] < 15)
                retried.append(start)
    return {"words": sorted(words, key=lambda w: w["start"]),
            "reviewRequired": True, "retriedPrefixSeconds": retried}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--language", choices=["ru", "uk", "en"])
    parser.add_argument("--allow-upload", action="store_true", help="Send this file to Groq only after the owner's explicit approval")
    args = parser.parse_args()
    if not args.audio.is_file() or not 1 <= args.audio.stat().st_size <= MAX_BYTES:
        parser.error("Choose an audio file up to 25 MB")
    if args.output.exists() or args.output.resolve() == args.audio.resolve():
        parser.error("Output must be a separate new file")
    if not args.allow_upload:
        print(json.dumps({"mode": "dry-run", "uploaded": False, "audioBytes": args.audio.stat().st_size,
                          "model": "whisper-large-v3", "timestamps": ["word", "segment"],
                          "needs": "Owner approval, Groq account/terms and a server-side GROQ_API_KEY"}))
        return
    key = os.environ.get("GROQ_API_KEY", "").strip()
    if not key:
        parser.error("GROQ_API_KEY is missing; no file was uploaded")
    try:
        result = transcribe_audio(args.audio, key, args.language)
    except (TranscriptionQuota, RuntimeError) as error:
        raise SystemExit(str(error)) from None
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(result, output, ensure_ascii=False, indent=2)
    print(json.dumps({"done": True, "words": len(result["words"]), "elapsedSeconds": result["evaluation"]["elapsedSeconds"],
                      "output": str(args.output)}))


if __name__ == "__main__":
    main()
