"""Run the existing desktop pipeline, adapting only its environment and output."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "scripts/stems"))
sys.path.insert(0, str(ROOT / "scripts/recognition-benchmark"))
import score as scoring
import separate
from mobile_score import tablature


def mobile_result(score):
    tab = tablature(score)
    if not tab:
        raise ValueError("Missing score")
    times = [t for bar in tab["grid"] for t in bar["beats"][:-1]]
    times.append(tab["grid"][-1]["beats"][-1])
    labels = tab["chords"]
    unit = 96 / tab["beatUnit"]
    segments = []
    for i, label in enumerate(labels):
        start = times[round(label["tick"] / unit)]
        end = min(score["duration"], times[round(labels[i+1]["tick"] / unit)]
                  if i+1 < len(labels) else times[-1])
        if start < end:
            segments.append(dict(start=start, end=end, chord=label["name"], confidence=0))
    return dict(engine="chroma-v2", duration=score["duration"], segments=segments,
                tempo=tab["tempo"], stemScore=tab)


def export_mobile(score, target):
    scoring.validate(score)
    target.write_text(json.dumps(mobile_result(score), allow_nan=False,
                                 default=scoring._json_scalar, separators=(",", ":")))


def direct_result(ctx, duration, arranged, analyses, root, band, waveform=None, bass=None):
    """Use Direct's final joint notation with the performed attacks and releases."""
    import numpy as np
    from notation import articulation
    from pulse import PPQ
    from score_cleanup import unpack
    from tonal_context import LABELS

    grid, vocals, hits = band
    bars = grid["bars"]
    grid["bpm"] = int(round(60 / np.median(np.diff(ctx.ticks))))
    harmony = [[] for _ in bars]
    previous = None
    for row, bar in zip(harmony, bars):
        for beat, time in enumerate(bar["beats"][:-1]):
            i = min(len(ctx.times)-1, np.searchsorted(ctx.times, time))
            if i and time - ctx.times[i-1] < ctx.times[i] - time:
                i -= 1
            name = LABELS[ctx.chords[i]]
            if name != previous:
                row.append((beat * PPQ, name))
                previous = name

    tracks = []
    for part, (setup, attacks), expression in zip(root.findall("part"), arranged, analyses, strict=True):
        notes = unpack(part)[0]
        played = {(t, p): end for t, end, p, *_ in attacks}
        timing = dict(zip(sorted({n["tick"] for n in notes}), expression, strict=True))
        for note in notes:
            start, _, marks, _ = timing[note["tick"]]
            note.update(start=start, end=played[start, note["midi"]], kind="picking",
                        techniques=["palmMute"] if "PM" in marks else [])
            if "Accent" in marks:
                note["accent"] = "accent"
        if waveform is not None:
            articulation(waveform, notes, mobile=True)
            for note in notes:
                if "palmMute" in note["techniques"]:
                    note["techniques"] = ["palmMute"]
                    note["kind"] = "muted"
        tracks.append(dict(notes=notes, setup=setup, bars=[dict(chords=row) for row in harmony]))
    occupied = {h["tick"] // (PPQ * ctx.count) for h in hits}
    return mobile_result(dict(clock=grid, duration=duration, tracks=tracks,
                              vocals=vocals, bass=bass, drums=hits if len(occupied) > 8 else []))


def split_direct(song, check_lead, vocals, gaps):
    from direct_cli import stems
    if not check_lead or not vocals:
        raise ValueError("Expected the Direct band configuration")
    with ThreadPoolExecutor(1) as pool:
        decoding = pool.submit(separate.decode, song)
        net = separate.session(deterministic=True)
        if net.get_providers()[0] != "CUDAExecutionProvider":
            raise RuntimeError("CUDA unavailable")
        net.disable_fallback()
        mix = decoding.result()
    def progress(done, total):
        print(f"{100 * done // total}%", flush=True)

    guitar, voice, drums, bass = stems(mix, net, ["Гитары", "Вокал", "Ударные", "Бас"], gaps=gaps, progress=progress)
    print("Ритм и гитарные партии", flush=True)
    # Match the desktop band bus. Percussion needs the channels separately
    # to distinguish simultaneous cymbals before forming its mono signal.
    return guitar, voice.mean(axis=1), drums, bass.mean(axis=1)


def check_direct():
    import hashlib
    import numpy as np
    from solo_contour import activations
    import direct_band, direct_cli, direct_guitar, harmonic_line, misplaced_lead
    import lead_inference, lead_mask, guitar_roformer, vocal_boundaries, guitar_expression
    with vocal_boundaries.WEIGHTS.open("rb") as weights:
        if hashlib.file_digest(weights, "sha256").hexdigest() != vocal_boundaries.SHA256:
            raise ValueError("Unexpected vocal model")
    direct_guitar.load_model()
    guitar_roformer.load("lead", separate.CACHE / "lead-roformer/lead-3.2232.ckpt", "cpu")
    separate.library()
    pitch = activations(np.sin(np.arange(1600)*.1).astype("f"))
    if pitch.shape[1:] != (360,) or not np.isfinite(pitch).all():
        raise ValueError("Solo model failed its inference check")
    print("Direct models and renderer verified")


def save_direct(*args):
    print("Проверка аппликатур", flush=True)
    data = direct_result(*args)
    Path("result.json").write_text(json.dumps(data, allow_nan=False, default=scoring._json_scalar,
                                              separators=(",", ":")))


def run():
    # Bound decoded length and restrict demuxers before passing a plain WAV
    # to the existing analyzer. Never accept URLs or client-supplied paths.
    subprocess.run([
        "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file",
        "-format_whitelist", "aac,mp3,mov,flac,wav,ogg,caf", "-i", "input",
        "-map", "0:a:0", "-t", "901", "-ac", "2", "-ar", "44100",
        "-c:a", "pcm_f32le", "-map_metadata", "-1", "song.wav"
    ], check=True, timeout=20)
    size = Path("song.wav").stat().st_size
    if not 44100 * 8 <= size <= 900 * 44100 * 8 + 1024:
        raise ValueError("Unsupported duration")
    import direct_cli
    separate.ACCELERATE = True
    separate.FAST_CPU = False
    direct_cli.main(["song.wav", "out", "--check-lead", "--lead-mask", "--vocals",
                     "--joint-guitars", "--joint-double-stops", "--verify-solo"],
                    splitter=split_direct, on_score=save_direct)


def failure_location(error):
    # Omit exception text, source lines, absolute paths and all user input.
    import traceback
    frames = traceback.extract_tb(error.__traceback__)
    locations = [f"{Path(f.filename).name}:{f.lineno}" for f in frames
                 if Path(f.filename).is_relative_to(ROOT)]
    return "FT_FAILURE " + type(error).__name__ + " " + " ".join(locations[-6:])


if __name__ == "__main__":
    if sys.argv[1:] == ["--check"]:
        check_direct()
    else:
        try:
            run()
        except Exception as error:
            print(failure_location(error), flush=True)
            sys.exit(1)
