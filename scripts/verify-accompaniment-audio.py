"""Real audio regression: app samples -> Rust note model -> shared app matcher.

Only a local generated reference is used; no user song, network or native build.
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import tempfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--library", required=True, type=Path)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    args = parser.parse_args()
    scripts = Path(__file__).resolve().parent
    expected = [(0, 16, "pick-eight"), (16, 32, "six"), (32, 48, "pick-travis"), (48, 64, "syncopated-sixteenth")]
    with tempfile.TemporaryDirectory(prefix="freetune-rhythm-proof-") as temporary:
        directory = Path(temporary)
        source, plan, audio, output = [directory / name for name in ("source.json", "plan.json", "source.mp3", "analysis.json")]
        source.write_text(json.dumps({"duration": 64,
            "segments": [{"start": i*8, "end": (i+1)*8, "chord": "Am" if i%2 == 0 else "C", "confidence": .9} for i in range(8)],
            "accompaniment": {"tempo": 120, "sections": [{"start": start, "end": end, "phase": start+.05, "preset": preset} for start, end, preset in expected]}}))
        subprocess.run(["node", str(scripts / "create-song-preview-plan.cjs"), str(source), str(plan)], check=True, timeout=30)
        subprocess.run([sys.executable, str(scripts / "render-song-preview.py"), str(plan), "--output", str(audio), "--ffmpeg", args.ffmpeg], check=True, timeout=60)
        subprocess.run([sys.executable, str(scripts / "analyze-local-song.py"), str(audio), "--library", str(args.library.resolve()),
                        "--output", str(output), "--ffmpeg", args.ffmpeg, "--theory"], check=True, timeout=120)
        result = json.loads(output.read_text())
        if abs(result["accompaniment"]["tempo"] - 120) > 3:
            raise AssertionError("Reference pulse was not recovered")
        for start, end, preset in expected:
            recovered = sum(max(0, min(end, s["end"]) - max(start, s["start"]))
                            for s in result["accompaniment"]["sections"] if s["preset"] == preset)
            if recovered / (end - start) < .85:
                raise AssertionError(f"{preset}: recovered only {recovered:.2f}/{end-start}s")
            print(f"PASS {preset}: {recovered:.2f}/{end-start}s", flush=True)


if __name__ == "__main__":
    main()
