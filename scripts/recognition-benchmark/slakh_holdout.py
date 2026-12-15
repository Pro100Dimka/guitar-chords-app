"""Materialize a frozen, non-training multitrack challenge from the Slakh test split.
No annotation, path, instrument label, artist or title enters the native analyzer.
"""

import argparse
import bisect
import collections
import concurrent.futures
import csv
import hashlib
import itertools
import json
import os
import runpy
import subprocess
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path

import mido

URL = "https://huggingface.co/datasets/DreamyWanderer/Slakh2100-FLAC-Redux-Reduced/resolve/368add9a2d203ba8a416c44dff8936e720f83704/data/test/"
MANIFEST = Path(__file__).with_suffix(".csv")


def manifest():
    with MANIFEST.open(encoding="utf-8") as file:
        return list(csv.DictReader(file))


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def prepare(task):
    root, row = task
    key = row["id"]
    directory = root / "midi"
    directory.mkdir(exist_ok=True, parents=True)
    audio = root / (key + ".pcm")
    midi = directory / (key + ".mid")
    for target, source in [(midi, "all_src.mid"), (audio, "mix.flac")]:
        if not target.exists():
            part = target.with_suffix(".part")
            temp = target.with_suffix(".flac") if target == audio else part
            subprocess.run(
                [
                    "curl",
                    "-fsSL",
                    "--max-time",
                    "180",
                    "--retry",
                    "3",
                    URL + key + "/" + source,
                    "-o",
                    str(temp),
                ],
                check=True,
            )
            if target == audio:
                subprocess.run(
                    [
                        "ffmpeg",
                        "-v",
                        "error",
                        "-nostdin",
                        "-y",
                        "-i",
                        str(temp),
                        "-ac",
                        "1",
                        "-ar",
                        "16000",
                        "-f",
                        "s16le",
                        str(part),
                    ],
                    check=True,
                )
                temp.unlink()
            part.replace(target)
    if digest(midi) != row["midi_sha256"] or digest(audio) != row["pcm_sha256"]:
        raise ValueError(f"{key}: MIDI or decoded PCM differs from manifest")
    ref = read_midi(midi, audio.stat().st_size / 32000)
    path = root / "references"
    path.mkdir(exist_ok=True)
    (path / (key + ".json")).write_text(json.dumps(ref))
    return (
        key,
        len(ref["notes"]),
        len({r[4] for r in ref["notes"]}),
        len(ref["bars"]),
        len(ref["meters"]),
        ref.get("tempo"),
        len(ref["unpaired"]),
        ref["outside_audio"],
    )


def read_midi(src, duration):
    """Use the MIDI tick axis as published, without fitting to detected events."""
    f = mido.MidiFile(src)
    tpq = f.ticks_per_beat
    tempi = {0: 500000}
    signatures = {}
    tones = []
    unpaired = []
    for ti, lane in enumerate(f.tracks):
        tick = 0
        programs = collections.defaultdict(int)
        held = collections.defaultdict(collections.deque)
        for e in lane:
            tick += e.time
            if e.type == "set_tempo":
                tempi[tick] = e.tempo
            elif e.type == "time_signature":
                signatures[tick] = [e.numerator, e.denominator]
            elif e.type == "program_change":
                programs[e.channel] = e.program
            elif e.type in ("note_off", "note_on") and e.channel != 9:
                q = held[e.channel, e.note]
                if e.type == "note_on" and e.velocity:
                    q.append((tick, programs[e.channel]))
                elif q:
                    start, program = q.popleft()
                    if 24 <= program <= 31:
                        tones.append((start, tick, e.note, ti, program))
        for (channel, pitch), queue in held.items():
            for start, program in queue:
                if 24 <= program <= 31:
                    # Preserve the counted onset even when MIDI lacks a release.
                    unpaired.append([ti, channel, pitch, start])
                    tones.append((start, tick, pitch, ti, program))
    ticks = sorted(tempi)
    seconds = [0.0]
    for first, last in itertools.pairwise(ticks):
        seconds.append(seconds[-1] + mido.tick2second(last - first, tpq, tempi[first]))

    def sec(tick):
        i = bisect.bisect_right(ticks, tick) - 1
        return seconds[i] + mido.tick2second(tick - ticks[i], tpq, tempi[ticks[i]])

    attacks = sorted(
        (sec(a), sec(b), pitch, (b - a) / tpq, ti) for a, b, pitch, ti, program in tones
    )
    # Stop counting downbeats after the last musical event, not the FLAC tail
    # or any trailing metadata. The first labelled bar starts at MIDI time zero.
    end_tick = 0
    for lane in f.tracks:
        tick = 0
        for e in lane:
            tick += e.time
            if e.type in ("note_off", "note_on"):
                end_tick = max(end_tick, tick)
    meters = []
    bars = []
    entry = sorted(signatures.items())
    for i, (start, sig) in enumerate(entry):
        n, d = sig
        stop = min(entry[i + 1][0] if i + 1 < len(entry) else end_tick, end_tick)
        end = min(duration, sec(stop))
        if sec(start) >= end:
            continue
        meters.append([sec(start), end, sig])
        t = start
        while t < stop and sec(t) < duration:
            bars.append(sec(t))
            t += tpq * 4 * n / d
    ref = {
        "notes": attacks,
        "bars": bars,
        "meters": meters,
        "programs": {
            i: sorted({v[4] for v in tones if v[3] == i})
            for i in sorted({e[3] for e in tones})
        },
        "unpaired": unpaired,
        "outside_audio": sum(e[0] >= duration for e in attacks),
    }
    if len(set(tempi.values())) == 1:
        ref["tempo"] = 60_000_000 / tempi[0]
    return ref


def native(task):
    root, row, repo, lib, out = task
    key = row["id"]
    path = out / "raw" / (key + ".json")
    pcm = root / (key + ".pcm")
    if digest(pcm) != row["pcm_sha256"]:
        raise ValueError(f"Unexpected audio for {key}")
    if path.exists():
        return key, "cached"
    analyze = runpy.run_path(str(repo / "scripts/analyze-local-song.py"))["analyze_pcm"]
    tmp = path.with_suffix(".part")
    with redirect_stdout(StringIO()):
        r = analyze(pcm.read_bytes(), lib, raw_output=tmp)
    if abs(r["duration"] - pcm.stat().st_size / 32000) > 0.0005:
        raise ValueError(f"Partial render for {key}")
    tmp.replace(path)
    return key, r["duration"], r["elapsedSeconds"]


def replay(repo, output):
    """Use the same offline picker, SQLite submission and playback as the 486."""
    scores = output / "scores"
    scores.mkdir(exist_ok=True, parents=True)
    with subprocess.Popen(
        ["node", str(Path(__file__).with_name("score.cjs")), str(repo.resolve())],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    ) as node:
        for item in manifest():
            name = item["id"] + ".json"
            source, target = output / "raw" / name, scores / name
            if target.exists():
                raise FileExistsError(target)
            node.stdin.write(source.read_bytes().strip() + b"\n")
            node.stdin.flush()
            data = node.stdout.readline()
            if "tab" not in json.loads(data):
                raise ValueError(f"Missing response for {name}")
            target.write_bytes(data)
        node.stdin.close()
        if node.wait():
            raise RuntimeError("App replay failed")


if __name__ == "__main__":
    os.environ.setdefault("RAYON_NUM_THREADS", "1")
    a = argparse.ArgumentParser()
    a.add_argument("root", type=Path)
    a.add_argument("--repo", type=Path)
    a.add_argument("--output", type=Path)
    a.add_argument("--library", type=Path)
    a.add_argument("--stage", choices=["raw", "tab"], default="raw")
    a.add_argument("-j", type=int, default=5)
    args = a.parse_args()
    if args.stage == "tab":
        if not args.repo or not args.output:
            a.error("specify --repo and --output for the tab replay")
        replay(args.repo, args.output)
    elif args.repo:
        if not args.output:
            a.error("specify --output for native inference")
        lib = (
            args.library
            or args.repo
            / "android/song-fingerprint/target/release/libfreetune_song_fingerprint.so"
        )
        (args.output / "raw").mkdir(exist_ok=True, parents=True)
        jobs = [(args.root, r, args.repo, lib, args.output) for r in manifest()]
        with concurrent.futures.ProcessPoolExecutor(max_workers=args.j) as pool:
            for result in pool.map(native, jobs):
                print(*result, flush=True)
    else:
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.j) as pool:
            for result in pool.map(prepare, [(args.root, r) for r in manifest()]):
                print(*result, flush=True)
