"""Run the actual Rust stereo ABI and the mobile TS import. No label lookup here."""

import argparse
import ctypes as ct
import json
import resource
import subprocess
import time
from pathlib import Path

from stereo_probe import channels, analyze, infer


def run(audio, output, checkout, library, renderer, variants, dry=None, desktop=None):
    if not variants or set(variants) - set("ABCDEFGHI") or len(set(variants)) != len(variants):
        raise ValueError("Specify each desired variant once")
    if "A" in variants and variants != "A":
        raise ValueError("Baseline A requires a separate checkout and library")
    if "G" in variants and not dry:
        raise ValueError("G requires a real dry reference")
    if set(variants) & set("HI") and not desktop:
        raise ValueError("H and I require run_htdemucs.py outputs")
    output.mkdir(exist_ok=True, parents=True)
    mid, side = channels(audio)
    for name, buf in (("mid", mid), ("side", side)):
        channel = output / (name + ".pcm")
        if channel.exists() and channel.read_bytes() != buf:
            raise ValueError("Use a new directory for each input")
        channel.write_bytes(buf)
    if any((output / (letter + ".json")).exists() for letter in variants):
        raise FileExistsError("Choose an unused output directory to avoid stale results")
    lib = ct.CDLL(str(library.resolve()))
    for letter in variants:
        target = output / (letter + ".json")
        path = output / (letter + ".pcm")
        if letter in ("A", "B", "C", "E", "F"):
            # Project a separate listening copy outside the recognition timer.
            # The old renderer uses D for route 3. D in this comparison is Side.
            mode = "D" if letter == "A" else letter
            subprocess.run([renderer.resolve(), mode, output / "mid.pcm", path,
                            output / "side.pcm"], check=True)
        elif letter == "G":
            path.write_bytes(dry.read_bytes())
        elif letter == "D":
            path.write_bytes(side)
        elif letter in ("H", "I"):
            stem = "guitar" if letter == "H" else "instrumental"
            path.write_bytes((desktop / f"{audio.stem}-{stem}.pcm").read_bytes())
        if path.stat().st_size != len(mid):
            raise ValueError("Changed sample count")
        before = time.process_time()
        if letter in ("A", "F"):
            raw = analyze(library, mid, side)
        else:
            raw = infer(lib, path.read_bytes(), view="plain")
        metrics = {"cpu": time.process_time() - before,
                   "rss": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024,
                   "duration": raw["duration"]}
        target.write_text(json.dumps(raw, separators=(",", ":")))
        (output / (letter + "-perf.json")).write_text(json.dumps(metrics))
        print(audio.parent.name, letter, round(metrics["cpu"], 2), flush=True)
    score = Path(__file__).with_name("score.cjs")
    available = [k for k in variants if (output / (k + ".json")).is_file()]
    batch = "".join((output / (k + ".json")).read_text() + "\n" for k in available)
    results = subprocess.run(["node", score, checkout.resolve()], input=batch, text=True,
                             stdout=subprocess.PIPE, check=True)
    for k, line in zip(available, results.stdout.splitlines(), strict=True):
        (output / (k + "-score.json")).write_text(line)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    for name in ("audio", "output", "checkout", "library", "renderer"):
        p.add_argument(name, type=Path)
    p.add_argument("variants", help="A=baseline, B=minus voice, C=978 guitar, D=side, E=spatial, F=app, G=dry, H=HT guitar, I=HT instrumental")
    p.add_argument("--dry", type=Path)
    p.add_argument("--desktop", type=Path)
    run(**vars(p.parse_args()))
