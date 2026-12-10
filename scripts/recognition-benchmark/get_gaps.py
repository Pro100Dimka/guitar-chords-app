"""Download a fixed set of complete performances without filtering on model output."""

import concurrent.futures
import csv
import hashlib
import pathlib
import re
import subprocess

P = pathlib.Path
revision = "b4c89a33a639c7ae903e74102dfbb3e147e1417f"
base = f"https://huggingface.co/datasets/xavriley/GAPS/resolve/{revision}/"


def get(src, tgt):
    if not tgt.exists():
        tmp = tgt.with_suffix(tgt.suffix + ".part")
        subprocess.run(
            [
                "curl",
                "--connect-timeout",
                "20",
                "--max-time",
                "150",
                "-sSfL",
                "--retry",
                "3",
                base + src,
                "-o",
                str(tmp),
            ],
            check=True,
        )
        tmp.replace(tgt)


get("gaps_metadata_with_splits.csv", P("meta.csv"))
with open("meta.csv", encoding="utf-8") as metadata:
    d = list(csv.DictReader(metadata))


def key(i):
    return re.sub(r"[^a-z0-9]", "", i["title"].lower())


samples = [i for i in d if i["split"] == "test"]
for i in sorted(d, key=lambda r: float(r["cropped_duration"] or "inf")):
    if (
        i["split"] == "train"
        and i["timesig"] in {"2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "12/8"}
        and key(i)
        and key(i) not in map(key, samples)
    ):
        samples.append(i)
    if len(samples) == 100:
        break
assert len(set(map(key, samples))) == 100
print("Durations", sum(float(i["cropped_duration"]) for i in samples), flush=True)
with open("gaps.tsv", "w") as f:
    w = csv.writer(f, delimiter="\t")
    cols = [
        "id",
        "title",
        "composer_name_normalized",
        "timesig",
        "split",
        "cropped_duration",
        "syncpoint_count",
        "measures",
    ]
    w.writerow(cols)
    w.writerows([[i[c] for c in cols] for i in samples])
P("gaps").mkdir(exist_ok=True)


def fetch(i):
    sid = i["id"]
    target = P("gaps") / (sid + ".pcm")
    try:
        if not target.exists():
            src = target.with_suffix(".wav")
            tmp = target.with_suffix(".tmp")
            get(i["audio_path"], src)
            subprocess.run(
                [
                    "ffmpeg",
                    "-nostdin",
                    "-v",
                    "error",
                    "-y",
                    "-i",
                    str(src),
                    "-vn",
                    "-ac",
                    "1",
                    "-ar",
                    "16000",
                    "-f",
                    "s16le",
                    str(tmp),
                ],
                check=True,
            )
            tmp.replace(target)
            src.unlink()
        for remote, ext in [("midi", ".mid"), ("syncpoints", ".json")]:
            get(remote + "/" + sid + ext, target.with_suffix(ext))
        print(
            sid,
            i["split"],
            target.stat().st_size / 32000,
            hashlib.sha256(target.read_bytes()).hexdigest(),
            flush=True,
        )
    except (subprocess.SubprocessError, OSError) as e:
        raise RuntimeError(f"Could not retrieve {sid}") from e


with concurrent.futures.ThreadPoolExecutor(8) as pool:
    list(pool.map(fetch, samples[30:] + samples[:30]))
