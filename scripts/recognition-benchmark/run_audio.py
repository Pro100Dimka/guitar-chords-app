"""Run full, untrimmed performances through the released Rust C ABI and app TS.
References are used only to obtain stable ID lists and to select a split.
"""

import argparse
import concurrent.futures
import contextlib
import csv
import io
import json
from itertools import zip_longest
import multiprocessing
import os
import runpy
import subprocess
import time
import traceback
import zipfile
from pathlib import Path

os.environ.setdefault("RAYON_NUM_THREADS", "1")
os.environ["OMP_NUM_THREADS"] = "1"


def tasks():
    data = []

    def table(name):
        with open(name, encoding="utf-8") as metadata:
            return list(csv.DictReader(metadata, delimiter="\t"))

    with zipfile.ZipFile("mono.zip") as z:
        for f in sorted(z.namelist()):
            if f.endswith("_mic.wav"):
                key = f[:-8]
                split = (
                    "test" if key.split("_")[1].split("-")[0].endswith("3") else "train"
                )
                data.append((key, split, "GuitarSet"))
    if Path("gaps.tsv").exists():
        data.extend((x["id"], x["split"], "GAPS") for x in table("gaps.tsv"))
    if Path("electric").exists():
        data.extend((f"EG{i:02d}", "test", "EGSet12") for i in range(1, 13))
    if Path("synth.tsv").exists():
        data.extend((x["id"], x["split"], "synth") for x in table("synth.tsv"))
    return data


def balanced_guitarset(items):
    """Round-robin whole training takes across performers, without audio labels.

    Selection is deterministic and includes accompaniment and solo takes. A
    naive first-N lexical slice would sample only player 00, hiding performer
    variability and making the development subset misleading.
    """
    groups = {}
    for item in items:
        if item[2] != "GuitarSet":
            raise ValueError("Balanced selection requires GuitarSet takes")
        player = item[0].split("_", 1)[0]
        groups.setdefault(player, []).append(item)
    rows = [sorted(groups[key]) for key in sorted(groups)]
    return [item for round_ in zip_longest(*rows) for item in round_ if item]


def run(item):
    key, _, ds = item
    try:
        file = out / (key + ".json")
        if file.exists():
            return key, "cached"
        if ds == "GuitarSet":
            pcm = Path("gset") / (key + ".pcm")
            if not pcm.exists():
                with zipfile.ZipFile("mono.zip") as z:
                    wav = z.read(key + "_mic.wav")
                pcm.write_bytes(
                    subprocess.run(
                        [
                            "ffmpeg",
                            "-v",
                            "error",
                            "-i",
                            "pipe:0",
                            "-vn",
                            "-ac",
                            "1",
                            "-ar",
                            "16000",
                            "-f",
                            "s16le",
                            "pipe:1",
                        ],
                        input=wav,
                        stdout=subprocess.PIPE,
                        check=True,
                    ).stdout
                )
        elif ds == "GAPS":
            pcm = Path("gaps") / (key + ".pcm")
        elif ds == "EGSet12":
            pcm = Path("electric") / (key + ".pcm")
        else:
            pcm = Path("synth") / (key + ".pcm")
        if not pcm.is_file():
            return key, "missing"
        tmp = file.with_suffix(".part")
        tmp.unlink(missing_ok=True)
        with contextlib.redirect_stdout(io.StringIO()):
            result = analyze(pcm.read_bytes(), library, raw_output=tmp)
        if abs(result["duration"] - pcm.stat().st_size / 32000) > 0.0005:
            raise RuntimeError("duration mismatch")
        tmp.replace(file)
        return key, "ok", result["elapsedSeconds"]
    except (ValueError, RuntimeError, OSError, subprocess.SubprocessError):
        return key, "ERR", traceback.format_exc()


def score(items):
    node = None
    for key, _, _ in items:
        file = out / (key + ".json")
        target = tab / (key + ".json")
        if not file.is_file() or target.exists():
            continue
        if node is None or node.poll() is not None:
            node = subprocess.Popen(
                ["node", str(cli), str(repo)],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
            )
        try:
            node.stdin.write(file.read_bytes() + b"\n")
            node.stdin.flush()
            res = node.stdout.readline()
            if "tab" not in json.loads(res):
                raise ValueError("missing tab")
            temp = target.with_suffix(".part")
            temp.write_bytes(res)
            temp.replace(target)
        except (ValueError, OSError, subprocess.SubprocessError) as e:
            raise RuntimeError(f"Could not score {key}") from e
    if node is not None:
        node.stdin.close()
        if node.wait():
            raise RuntimeError("Node scoring failed")


if __name__ == "__main__":
    a = argparse.ArgumentParser()
    a.add_argument("repo", type=Path)
    a.add_argument("output", type=Path)
    a.add_argument("--cli", type=Path, default=Path(__file__).with_name("score.cjs"))
    a.add_argument("--library", type=Path)
    a.add_argument("-j", type=int, default=5)
    a.add_argument("--dataset", choices=["GuitarSet", "GAPS", "synth", "EGSet12"])
    a.add_argument("--split", choices=["train", "test"])
    a.add_argument("--limit", type=int)
    a.add_argument("--balanced-guitarset", action="store_true",
                   help="round-robin development takes across players; GuitarSet train only")
    a.add_argument("--stage", choices=["raw", "tab", "both"], default="both")
    args = a.parse_args()
    repo = args.repo.resolve()
    cli = args.cli.resolve()
    out = args.output / "raw"
    tab = args.output / "scores"
    library = (
        args.library
        or repo
        / "android/song-fingerprint/target/release/libfreetune_song_fingerprint.so"
    )
    analyze = runpy.run_path(str(repo / "scripts/analyze-local-song.py"))["analyze_pcm"]
    for d in (out, tab, Path("gset")):
        d.mkdir(parents=True, exist_ok=True)
    items = [
        x
        for x in tasks()
        if (not args.dataset or x[2] == args.dataset)
        and (not args.split or x[1] == args.split)
    ]
    items.sort(
        key=lambda x: (x[1] != "train", x[2] != "GuitarSet", x[0].split("_")[0], x[0])
    )
    if args.balanced_guitarset:
        if args.dataset != "GuitarSet" or args.split != "train":
            a.error("--balanced-guitarset is only valid for --dataset GuitarSet --split train")
        items = balanced_guitarset(items)
    items = items[: args.limit]
    started = time.monotonic()
    if args.stage != "tab":
        if not library.is_file():
            raise FileNotFoundError(library)
        failed = []
        with concurrent.futures.ProcessPoolExecutor(
            args.j, mp_context=multiprocessing.get_context("fork")
        ) as pool:
            for x in pool.map(run, items):
                print(round(time.monotonic() - started, 1), *x, flush=True)
                if x[1] not in ("ok", "cached"):
                    failed.append(x[0])
        if failed:
            raise RuntimeError(f"Missing or failed full analyses: {failed}")
    if args.stage != "raw":
        score(items)
        missing = [k for k, _, _ in items if not (tab / (k + ".json")).exists()]
        if missing:
            raise RuntimeError(f"Missing scores: {missing}")
    print(
        "finished",
        len(items),
        "in",
        round(time.monotonic() - started, 1),
        "s",
        flush=True,
    )
