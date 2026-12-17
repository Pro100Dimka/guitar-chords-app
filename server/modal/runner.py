"""Run the existing desktop pipeline, adapting only its environment and output."""
import json
from pathlib import Path
import subprocess
import sys

sys.path.insert(0, "/opt/ft/scripts/stems")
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
    sys.argv = ["separate", "song.wav", "--fresh", "--output", "out"]
    separate.main()
    score = json.loads(Path("out/Партитура/Партитура.json").read_text())
    Path("result.json").write_text(json.dumps(mobile_result(score), allow_nan=False,
                                             separators=(",", ":")))


if __name__ == "__main__":
    run()
