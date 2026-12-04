"""Run the mobile Rust chord core on a local audio file; no network/upload."""
import argparse
import ctypes
import json
from pathlib import Path
import subprocess
import sys
import time
import tempfile


def analyze(audio: Path, library: Path, ffmpeg: str, raw_output: Path | None = None):
    if not audio.is_file():
        raise ValueError("Audio file not found")
    decoded = subprocess.run(
        [ffmpeg, "-nostdin", "-v", "error", "-i", str(audio.resolve()),
         "-t", "901", "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "pipe:1"],
        capture_output=True, check=True, timeout=60,
    ).stdout
    if len(decoded) < 32000 or len(decoded) > 900 * 32000 or len(decoded) % 2:
        raise ValueError("Choose audio between 1 second and 15 minutes")
    core = ctypes.CDLL(str(library.resolve()))
    core.freetune_chords_new.restype = ctypes.c_void_p
    core.freetune_chords_push.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int16), ctypes.c_size_t]
    core.freetune_chords_push.restype = ctypes.c_int32
    core.freetune_chords_finish.argtypes = [ctypes.c_void_p]
    core.freetune_chords_finish.restype = ctypes.c_void_p
    core.freetune_chords_free.argtypes = [ctypes.c_void_p]
    core.freetune_chords_free.restype = None
    core.freetune_fingerprint_free.argtypes = [ctypes.c_void_p]
    core.freetune_fingerprint_free.restype = None
    handle = core.freetune_chords_new()
    if not handle:
        raise RuntimeError("Chord engine initialization failed")
    started = time.monotonic()
    last_progress = -1
    try:
        for offset in range(0, len(decoded), 8192):
            block = decoded[offset:offset + 8192]
            samples = (ctypes.c_int16 * (len(block) // 2)).from_buffer_copy(block)
            if core.freetune_chords_push(handle, samples, len(samples)):
                raise RuntimeError("Chord engine rejected audio")
            progress = int(min(100, (offset + len(block)) * 100 / len(decoded)))
            if progress // 10 != last_progress:
                print(f"Analysis {progress}%", flush=True)
                last_progress = progress // 10
        pointer = core.freetune_chords_finish(handle)
        if not pointer:
            raise RuntimeError("Chord engine could not finish")
        try:
            raw = json.loads(ctypes.string_at(pointer).decode("utf-8"))
        finally:
            core.freetune_fingerprint_free(pointer)
        if raw_output is not None:
            with raw_output.open("x", encoding="utf-8") as output:
                json.dump(raw, output, ensure_ascii=False)
        return {"engine": raw["engine"], "duration": raw["duration"], "key": raw.get("key"),
                "elapsedSeconds": round(time.monotonic() - started, 3), "segments": raw["segments"],
                **{key: raw[key] for key in ("tempo", "noteEventsVersion", "noteEvents", "noteEventsTruncated", "noteEventsCoverageEnd") if key in raw}}
    finally:
        core.freetune_chords_free(handle)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path)
    parser.add_argument("--library", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--raw-output", type=Path)
    parser.add_argument("--theory", action="store_true", help="Apply the same JS theory draft used on iPhone")
    parser.add_argument("--preview-audio", type=Path, help="Also create an MP3 audition with the shared theory and automatic accompaniment")
    args = parser.parse_args()
    if args.output.exists() or args.output.resolve() == args.audio.resolve():
        parser.error("Output must be a new file; the audio is never overwritten")
    if args.raw_output and args.raw_output.exists():
        parser.error("Raw output must be a new file")
    if args.preview_audio and (args.preview_audio.exists() or args.preview_audio.resolve() == args.output.resolve()):
        parser.error("Audio preview must be a separate new file")
    result = analyze(args.audio, args.library, args.ffmpeg, args.raw_output)
    if args.theory or args.preview_audio:
        process = subprocess.run(["node", "--experimental-strip-types", str(Path(__file__).with_name("apply-chord-theory.cjs"))], input=json.dumps(result), text=True, encoding="utf-8", capture_output=True, check=True, timeout=10)
        result = json.loads(process.stdout)
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(result, output, ensure_ascii=False, indent=2)
        output.write("\n")
    print(f"DONE: {len(result['segments'])} intervals, {result['elapsedSeconds']} seconds of analysis", flush=True)
    print(args.output, flush=True)
    if args.preview_audio:
        with tempfile.TemporaryDirectory(prefix="freetune-preview-") as directory:
            plan = Path(directory) / "plan.json"
            subprocess.run(["node", str(Path(__file__).with_name("create-song-preview-plan.cjs")), str(args.output), str(plan)], check=True, timeout=30)
            subprocess.run([sys.executable, str(Path(__file__).with_name("render-song-preview.py")), str(plan), "--output", str(args.preview_audio), "--ffmpeg", args.ffmpeg], check=True, timeout=120)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
