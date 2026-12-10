"""Cold-process native benchmark using the same 16 kHz PCM for every route."""

import argparse
import csv
import ctypes
import hashlib
import json
import multiprocessing
import os
import resource
import time
from pathlib import Path

os.environ.setdefault("RAYON_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")


def analyze(item):
    key, src, checksum, route, lib, directory = item
    pcm = src.read_bytes()
    if hashlib.sha256(pcm).hexdigest() != checksum:
        raise ValueError(f"PCM hash mismatch for {key}")
    target = directory / "raw" / (key + ".json")
    if target.exists():
        raise FileExistsError(target)
    cpu = time.process_time()
    elapsed = time.perf_counter()
    core = ctypes.CDLL(str(lib.resolve()))
    ptr = ctypes.c_void_p
    core.freetune_chords_new_route.argtypes = [ctypes.c_int]
    core.freetune_chords_new_route.restype = ptr
    core.freetune_chords_push.argtypes = [ptr, ptr, ctypes.c_size_t]
    core.freetune_chords_push.restype = ctypes.c_int32
    core.freetune_chords_finish.argtypes = [ptr]
    core.freetune_chords_finish.restype = ptr
    core.freetune_fingerprint_free.argtypes = [ptr]
    core.freetune_fingerprint_free.restype = None
    core.freetune_chords_free.argtypes = [ptr]
    core.freetune_chords_free.restype = None
    handle = core.freetune_chords_new_route("ABCD".index(route))
    if not handle:
        raise RuntimeError(f"{key}: analyzer failed to load")
    try:
        for i in range(0, len(pcm), 8192):
            buf = pcm[i : i + 8192]
            if core.freetune_chords_push(handle, buf, len(buf) // 2):
                raise RuntimeError(f"{key}: stream rejected")
        output = core.freetune_chords_finish(handle)
        if not output:
            raise RuntimeError(f"{key}: finish failed")
        try:
            native = ctypes.string_at(output)
        finally:
            core.freetune_fingerprint_free(output)
    finally:
        core.freetune_chords_free(handle)
    elapsed = time.perf_counter() - elapsed
    cpu = time.process_time() - cpu
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
    secs = len(pcm) / 32000
    raw = json.loads(native)
    if abs(raw["duration"] - secs) > 0.0005:
        raise RuntimeError(f"{key}: wrong duration")
    target.write_bytes(native)
    return {
        "id": key,
        "route": route,
        "seconds": secs,
        "elapsed": elapsed,
        "cpu_s": cpu,
        "peak_rss_mib": peak,
        "rtf": elapsed / secs,
        "pcm_sha256": checksum,
    }


def sources(args):
    if args.set == "existing":
        with Path(__file__).with_name("inputs.csv").open() as f:
            for row in csv.DictReader(f):
                if args.train_only and row["split"] != "train":
                    continue
                d = {
                    "GuitarSet": "gset",
                    "EGSet12": "electric",
                    "GAPS": "gaps",
                    "synth": "synth",
                }[row["dataset"]]
                yield row["id"], Path(d) / (row["id"] + ".pcm"), row["pcm_sha256"]
    elif args.set == "slakh":
        with Path(__file__).with_name("slakh_holdout.csv").open() as f:
            for row in csv.DictReader(f):
                yield row["id"], args.holdout / (row["id"] + ".pcm"), row["pcm_sha256"]
    else:
        with (args.challenge / "inputs.csv").open() as f:
            for row in csv.DictReader(f):
                yield (
                    row["id"],
                    args.challenge / args.set / (row["id"] + ".pcm"),
                    row[args.set + "_sha256"],
                )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--library", type=Path, required=True)
    parser.add_argument(
        "--set", choices=["existing", "slakh", "mix", "vocal", "guitar"], required=True
    )
    parser.add_argument("--route", choices=list("ABCD"), required=True)
    parser.add_argument(
        "--train-only",
        action="store_true",
        help="Only the original development recordings",
    )
    parser.add_argument("--holdout", type=Path, default=Path("phase2/holdout"))
    parser.add_argument("--challenge", type=Path, default=Path("phase2/routes"))
    parser.add_argument("-j", type=int, default=4)
    args = parser.parse_args()
    if args.train_only and args.set != "existing":
        parser.error("Only the existing dataset has a training split")
    jobs = [(*x, args.route, args.library, args.output) for x in sources(args)]
    if args.train_only:
        jobs.sort(key=lambda task: task[2])
    for folder in ["raw", "scores"]:
        (args.output / folder).mkdir(parents=True, exist_ok=True)
    if any((args.output / "raw").glob("*.json")):
        raise FileExistsError("Choose an unused output path")
    (args.output / "native-sha256.txt").write_text(
        hashlib.sha256(args.library.read_bytes()).hexdigest() + "\n"
    )
    with (args.output / "performance.csv").open("w", newline="") as file:
        writer = None
        # A fresh process per recording keeps the previous high-water RSS out.
        with multiprocessing.get_context("fork").Pool(
            args.j, maxtasksperchild=1
        ) as pool:
            for r in pool.imap_unordered(analyze, jobs, chunksize=1):
                if writer is None:
                    writer = csv.DictWriter(file, fieldnames=list(r))
                    writer.writeheader()
                writer.writerow(r)
                file.flush()
                print(
                    r["id"], r["seconds"], r["elapsed"], r["peak_rss_mib"], flush=True
                )


if __name__ == "__main__":
    main()
