"""Download public acoustic and electric recordings at benchmark setup time only."""

import concurrent.futures
import hashlib
import json
import subprocess
from pathlib import Path


def retrieve(task):
    record, filename, dest, checksum = task
    url = f"https://zenodo.org/records/{record}/files/{filename}?download=1"
    target = Path(dest)
    if not target.exists():
        tmp = target.with_suffix(target.suffix + ".tmp")
        subprocess.run(
            ["curl", "--retry", "3", "-fsSL", url, "-o", str(tmp)], check=True
        )
        tmp.replace(target)
    with target.open("rb") as f:
        if hashlib.file_digest(f, "md5").hexdigest() != checksum:
            raise ValueError(f"checksum mismatch: {target}")
    if target.suffix == ".wav":
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-y",
                "-i",
                str(target),
                "-vn",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-f",
                "s16le",
                str(target.with_suffix(".pcm")),
            ],
            check=True,
        )


def main():
    jobs = [
        (3371780, "audio_mono-mic.zip", "mono.zip", "275966d6610ac34999b58426beb119c3"),
        (
            3371780,
            "annotation.zip",
            "annotation.zip",
            "b39b78e63d3446f2e54ddb7a54df9b10",
        ),
    ]
    output = Path("electric")
    output.mkdir(exist_ok=True)
    data = json.loads(
        subprocess.check_output(
            ["curl", "-fsSL", "--retry", "3", "https://zenodo.org/api/records/11406378"]
        )
    )
    for item in data["files"]:
        name = item["key"]
        if name.endswith((".wav", ".jams")):
            jobs.append(
                (11406378, name, output / ("EG" + name), item["checksum"].split(":")[1])
            )
    if len(jobs) != 26:
        raise ValueError("Unexpected EGSet12 manifest")
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        list(pool.map(retrieve, jobs))


if __name__ == "__main__":
    main()
