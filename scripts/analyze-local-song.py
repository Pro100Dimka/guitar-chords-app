"""Run the mobile Rust chord core on a local audio file; no network/upload."""
import argparse
import ctypes
import json
from pathlib import Path
from statistics import median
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
    return analyze_pcm(decoded, library, raw_output=raw_output)


def analyze_pcm(decoded: bytes, library: Path, *, filtered=False, raw_output=None):
    if len(decoded) < 32000 or len(decoded) > 900 * 32000 or len(decoded) % 2:
        raise ValueError("Choose audio between 1 second and 15 minutes")
    core = ctypes.CDLL(str(library.resolve()))
    core.freetune_chords_new.restype = ctypes.c_void_p
    if filtered:
        core.freetune_chords_new_filtered_side.restype = ctypes.c_void_p
    core.freetune_chords_push.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int16), ctypes.c_size_t]
    core.freetune_chords_push.restype = ctypes.c_int32
    core.freetune_chords_finish.argtypes = [ctypes.c_void_p]
    core.freetune_chords_finish.restype = ctypes.c_void_p
    core.freetune_chords_free.argtypes = [ctypes.c_void_p]
    core.freetune_chords_free.restype = None
    core.freetune_fingerprint_free.argtypes = [ctypes.c_void_p]
    core.freetune_fingerprint_free.restype = None
    handle = (core.freetune_chords_new_filtered_side() if filtered
              else core.freetune_chords_new())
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
                **{key: raw[key] for key in ("tempo", "rhythmGrid", "noteEventsVersion", "noteEvents", "noteEventsTruncated", "noteEventsCoverageEnd", "transients", "lowOctaveSupport") if key in raw}}
    finally:
        core.freetune_chords_free(handle)


def analyze_stereo_guitars(audio, library, ffmpeg, *, native=False):
    import numpy as np
    from separate_stereo_guitars import RATE, separate_stereo_guitars

    sample_format = "s16le" if native else "f32le"
    decoded = subprocess.run(
        [ffmpeg, "-nostdin", "-v", "error", "-i", str(audio.resolve()),
         "-t", "901", "-vn", "-ac", "2", "-ar", str(RATE), "-f", sample_format, "pipe:1"],
        capture_output=True, check=True, timeout=60,
    ).stdout
    stereo = np.frombuffer(decoded, dtype="<i2" if native else "<f4").reshape(-1, 2).T
    if not RATE <= stereo.shape[1] <= 900 * RATE:
        raise ValueError("Choose audio between 1 second and 15 minutes")
    if native:
        core = ctypes.CDLL(str(library.resolve()))
        analyze_parts = core.freetune_chords_stereo_parts
        analyze_parts.restype = ctypes.c_void_p
        pcm = ctypes.POINTER(ctypes.c_int16)
        analyze_parts.argtypes = [pcm, pcm, ctypes.c_size_t]
        core.freetune_fingerprint_free.argtypes = [ctypes.c_void_p]
        core.freetune_fingerprint_free.restype = None
        left, right = (np.ascontiguousarray(channel) for channel in stereo)
        result = analyze_parts(left.ctypes.data_as(pcm), right.ctypes.data_as(pcm), len(left))
        if not result:
            raise RuntimeError("Native guitar separation failed")
        try:
            return json.loads(ctypes.string_at(result))
        finally:
            core.freetune_fingerprint_free(result)

    parts = []
    for part in separate_stereo_guitars(stereo):
        candidate = analyze_pcm(np.clip(np.rint(part * 32768), -32768, 32767)
                                .astype("<i2").tobytes(), library)
        evidence = [note.get("noteEvidence", 0) for note in candidate.get("noteEvents", ())]
        # A stable stereo position can belong to percussion. Require sustained
        # pitch evidence across the candidate's notes before returning a part.
        if evidence and median(evidence) >= .60:
            parts.append(candidate)
    return parts if len(parts) >= 2 else []


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path)
    parser.add_argument("--library", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--raw-output", type=Path)
    parser.add_argument("--theory", action="store_true", help="Apply the same JS theory draft used on iPhone")
    guitar_input = parser.add_mutually_exclusive_group()
    guitar_input.add_argument("--guitar-audio", type=Path, help="Rank accompaniment from a local guitar stem on the same timeline")
    guitar_input.add_argument("--guitar-model", type=Path, help="Automatically extract the guitar with a local six-source HT-Demucs ONNX model")
    guitar_input.add_argument("--stereo-guitars", action="store_true",
                              help="Experimentally separate guitar parts with distinct stereo positions")
    guitar_input.add_argument("--native-stereo-guitars", action="store_true",
                              help="Audit stereo guitar separation in the shared Rust core")
    parser.add_argument("--vocal-model", type=Path,
                        help="Subtract vocals with the local HT-Demucs ONNX model before analyzing all guitar parts")
    parser.add_argument("--defer-theory", action="store_true", help="Return raw guitar evidence for the app to interpret")
    parser.add_argument("--preview-audio", type=Path, help="Also create an MP3 audition with the shared theory and automatic accompaniment")
    args = parser.parse_args()
    if args.vocal_model and (args.guitar_audio or args.guitar_model):
        parser.error("Vocal removal requires analyzing all guitars from the same cleaned audio")
    if args.defer_theory and (args.theory or args.preview_audio):
        parser.error("Deferred theory cannot be combined with theory or audio preview")
    if args.output.exists() or args.output.resolve() == args.audio.resolve():
        parser.error("Output must be a new file; the audio is never overwritten")
    if args.raw_output and args.raw_output.exists():
        parser.error("Raw output must be a new file")
    if args.preview_audio and (args.preview_audio.exists() or args.preview_audio.resolve() == args.output.resolve()):
        parser.error("Audio preview must be a separate new file")
    stereo_guitars = args.stereo_guitars or args.native_stereo_guitars or args.vocal_model is not None
    if args.vocal_model:
        from separate_guitar import separate_guitar
        with tempfile.TemporaryDirectory(prefix="freetune-instrumental-", dir=args.output.resolve().parent) as directory:
            instrumental = Path(directory) / "instrumental.wav"
            separate_guitar(args.audio, args.vocal_model, instrumental, args.ffmpeg, without_vocals=True)
            result = analyze(instrumental, args.library, args.ffmpeg, args.raw_output)
            result["guitarParts"] = analyze_stereo_guitars(
                instrumental, args.library, args.ffmpeg, native=not args.stereo_guitars
            )
    else:
        result = analyze(args.audio, args.library, args.ffmpeg, args.raw_output)
        if stereo_guitars:
            result["guitarParts"] = analyze_stereo_guitars(
                args.audio, args.library, args.ffmpeg, native=args.native_stereo_guitars
            )
    guitar = None
    if args.guitar_model:
        from separate_guitar import separate_guitar
        with tempfile.TemporaryDirectory(prefix="freetune-guitar-") as directory:
            stem = Path(directory) / "guitar.wav"
            separate_guitar(args.audio, args.guitar_model, stem, args.ffmpeg)
            guitar = analyze(stem, args.library, args.ffmpeg)
    elif args.guitar_audio:
        guitar = analyze(args.guitar_audio, args.library, args.ffmpeg)
    if guitar is not None:
        if abs(result["duration"] - guitar["duration"]) > 0.08:
            parser.error("The song and guitar stem must share the same timeline and duration")
        result["guitarEvidence"] = {
            key: guitar[key] for key in (
                "engine", "duration", "key", "segments", "noteEventsVersion",
                "noteEvents", "noteEventsTruncated", "transients",
            )
            if key in guitar
        }
    if not args.defer_theory and (args.theory or args.preview_audio or guitar is not None or stereo_guitars):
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
