"""Run the actual Rust stereo ABI and the mobile TS import. No label lookup here."""

import argparse
import ctypes as ct
import json
import resource
import subprocess
import time
from pathlib import Path

from stereo_probe import channels, analyze, infer


def run(audio, output, checkout, library, renderer, variants, dry=None):
    output.mkdir(exist_ok=True, parents=True)
    mid, side = channels(audio)
    for name, buf in (("mid", mid), ("side", side)):
        (output / (name + ".pcm")).write_bytes(buf)
    lib = ct.CDLL(str(library.resolve()))
    for letter in variants:
        target = output / (letter + ".json")
        if target.exists():
            continue
        before = time.process_time()
        if letter in ("A", "F"):
            raw = analyze(library, mid, side)
        else:
            path = output / (letter + ".pcm")
            if letter == "G":
                if not dry:
                    continue
                path.write_bytes(dry.read_bytes())
            elif letter == "D":
                path.write_bytes(side)
            elif letter in ("B", "C", "E"):
                path.unlink(missing_ok=True)
                subprocess.run([renderer, letter, output / "mid.pcm", path, output / "side.pcm"], check=True)
            else:
                raise ValueError(letter)
            signal = path.read_bytes()
            if len(signal) != len(mid):
                raise ValueError("changed sample count")
            raw = infer(lib, signal, view="plain")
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
    p.add_argument("variants", help="A=baseline, B=minus voice, C=978 guitar, D=side, E=spatial, F=app, G=dry")
    p.add_argument("--dry", type=Path)
    run(**vars(p.parse_args()))
