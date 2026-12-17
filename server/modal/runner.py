"""Run the existing desktop pipeline, adapting only its environment and output."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "scripts/stems"))
sys.path.insert(0, str(ROOT / "scripts/recognition-benchmark"))
import score as scoring
import observations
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


DESKTOP_DEFAULTS = {
    "FREETUNE_GRIP_SYNTHESIS": "1",
    "FREETUNE_POSITION_EDITION": "1",
    "FREETUNE_EXPERIMENTAL_LEAD": "all",
}


def ensemble_score(check=False):
    for name, value in DESKTOP_DEFAULTS.items():
        os.environ.setdefault(name, value)
    import desktop_ensemble as ensemble
    ensemble.CACHE = ROOT / "cache/pc-ensemble-v1"
    with tempfile.TemporaryDirectory() as tmp:
        ensemble.prepare_gtp(Path(tmp))
        if check:
            # Fail during image build if a lazily loaded analysis stage is missing.
            import drum_score, grip_synthesis, playing_position, picking_run
            import split_overtones, lead_sustain, guitar_conflicts, rhythm_edition
            import numpy as np
            audio = np.zeros(32000, dtype=np.float32)
            model = ensemble.load_riley(ensemble.CACHE/"guitar-fl.pth").eval()
            ensemble.predict(model, audio, "cpu", float("inf"))
            ensemble.gaps_onsets.detector(
                ensemble.CACHE/"guitar-gaps-paper-version-12200_iterations.pth")(audio)
            ensemble.strum_detector.detector(ensemble.CACHE/"strum.ckpt")(audio)
            print("GTP, GAPS and Klangio verified")
            return
        if not ensemble.torch.cuda.is_available():
            raise RuntimeError("CUDA unavailable for ensemble")
        # This process handles one song. Replace only the desktop file exporter.
        scoring.save = export_mobile
        scoring.transcribe(Path("song.wav"), Path("out"), Path("result.json"),
                           decoder=ensemble.decode)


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
    observations.feature_binary = lambda: "/usr/local/bin/stem_features"
    separate.CACHE = Path("/opt/ft/cache")
    separate.TOOLS = separate.CACHE / "graph-tools"
    separate.ACCELERATE = True
    separate.FAST_CPU = False
    session = separate.session

    def cuda(cpu=False, ort_only=False):
        if cpu or ort_only:
            raise RuntimeError("No CPU retry")
        network = session()
        if network.get_providers()[0] != "CUDAExecutionProvider":
            raise RuntimeError("No CUDA")
        network.disable_fallback()
        return network

    separate.session = cuda
    sys.argv = ["separate", "song.wav", "--fresh", "--compact", "--stems-only", "--output", "out"]
    separate.main()
    print("Ритм и гитарные партии…", flush=True)
    ensemble_score()


if __name__ == "__main__":
    if sys.argv[1:] == ["--check"]:
        ensemble_score(check=True)
    else:
        run()
