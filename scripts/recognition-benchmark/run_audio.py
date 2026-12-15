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
    """Stratify whole takes by performer AND backing family without annotations.

    Six performers and ten training backing families provide 12 full comp/solo
    pairs in the first 24 takes. Taking the first four lexical takes per player
    instead would sample only the two BN1 arrangements (a hidden style bias).
    Keep all source takes even when some have no corresponding paired view.
    """
    grouped = {}
    leftovers = []
    for item in items:
        if item[2] != "GuitarSet":
            raise ValueError("Balanced selection requires GuitarSet takes")
        ident = item[0]
        if "_" not in ident:
            leftovers.append(item)
            continue
        player, rest = ident.split("_", 1)
        if "_" not in rest:
            leftovers.append(item)
            continue
        arrangement, take = ident.rsplit("_", 1)
        if take not in ("comp", "solo"):
            leftovers.append(item)
            continue
        family = arrangement.split("_", 1)[1].split("-", 1)[0]
        grouped.setdefault(player, {}).setdefault(family, {}).setdefault(
            arrangement, {}
        )[take] = item

    players = sorted(grouped)
    families = sorted({family for groups in grouped.values() for family in groups})
    per_player = []
    for index, player in enumerate(players):
        groups = grouped[player]
        rotated = families[2 * index % len(families):] + families[:2 * index % len(families)]
        rounds = max((len(options) for options in groups.values()), default=0)
        ordered = []
        for visit in range(rounds):
            for family in rotated:
                options = groups.get(family, {})
                keys = sorted(options)
                if visit >= len(keys):
                    continue
                pair = options[keys[(visit + index) % len(keys)]]
                if "comp" in pair and "solo" in pair:
                    ordered.append((pair["comp"], pair["solo"]))
                else:
                    leftovers.extend(pair.values())
        per_player.append(ordered)
    selected = [
        item
        for one_round in zip_longest(*per_player)
        for pair in one_round if pair is not None
        for item in pair
    ]
    return selected + sorted(leftovers)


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
    a.add_argument("--split", choices=["train", "test", "validation", "holdout", "all"])
    a.add_argument("--performer-holdout-60", action="store_true",
                   help="Use the separately prepared, frozen GuitarSet performer split")
    a.add_argument("--limit", type=int)
    a.add_argument("--balanced-guitarset", action="store_true",
                   help="round-robin development takes across players; GuitarSet train only")
    a.add_argument("--stage", choices=["raw", "tab", "both"], default="both")
    args = a.parse_args()
    if args.performer_holdout_60:
        if args.split not in ("train", "validation", "holdout", "all"):
            a.error("Choose --split train, validation, holdout or all explicitly")
        if args.dataset not in (None, "GuitarSet") or args.balanced_guitarset:
            a.error("The performer-holdout protocol is fixed GuitarSet only")
        from performer_holdout import prepared_tasks
        source_items = prepared_tasks()
    else:
        if args.split in ("validation", "holdout", "all"):
            a.error("This split requires --performer-holdout-60")
        source_items = tasks()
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
        for x in source_items
        if (not args.dataset or x[2] == args.dataset)
        and (args.split in (None, "all") or x[1] == args.split)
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
