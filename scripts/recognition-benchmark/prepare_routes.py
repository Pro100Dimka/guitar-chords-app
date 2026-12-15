"""Paired separation tests. Audio is prepared offline before recognition.

Original full mix, same mix plus unrelated singing, original guitar buses alone.
No reference label is sent to the recognition interface.
"""

import argparse
import csv
import hashlib
import subprocess
import zipfile
from pathlib import Path

import numpy as np
from fetch_public import retrieve
from generate_mixes import make_piece


def checksum(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def singing(archive, name):
    voice = subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-i",
            "pipe:0",
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-f",
            "f32le",
            "pipe:1",
        ],
        input=archive.read(name),
        stdout=subprocess.PIPE,
        check=True,
    ).stdout
    return np.frombuffer(voice, dtype="<f4").astype(float)


def vocal_mix(mix, voice):
    # Repeated a cappella, no time/pitch adaptation or reference alignment.
    source = np.fromfile(mix, dtype="<i2").astype(float)
    v = np.resize(voice, source.shape)
    v *= (10 ** (-6 / 20)) * np.sqrt(np.mean(source**2) / np.mean(v**2))
    combined = source + v
    return (combined * 29200 / np.max(np.abs(combined))).astype("<i2").tobytes()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("dest", type=Path)
    dest = parser.parse_args().dest
    for suffix in ["mix", "guitar", "vocal"]:
        (dest / suffix).mkdir(parents=True, exist_ok=True)
    with Path(__file__).with_name("inputs.csv").open() as f:
        original = {
            r["id"]: r["pcm_sha256"]
            for r in csv.DictReader(f)
            if r["dataset"] == "synth"
        }
    data = dest / "vocadito.zip"
    retrieve((5578807, "vocadito.zip", data, "dea40fd18f14d899643c4ba221b33a46"))
    with (
        zipfile.ZipFile(data) as z,
        (dest / "inputs.csv").open("w", newline="") as csvfile,
    ):
        names = sorted(
            n for n in z.namelist() if n.startswith("Audio/") and n.endswith(".wav")
        )
        writer = csv.writer(csvfile)
        writer.writerow(["id", "voice", "mix_sha256", "vocal_sha256", "guitar_sha256"])
        for i, expected in enumerate(sorted(original)):
            key = make_piece(i, dest / "mix", dest / "guitar")[0]
            mix, vocal, guitar = [
                dest / sub / (key + ".pcm") for sub in ("mix", "vocal", "guitar")
            ]
            if key != expected or checksum(mix) != original[key]:
                raise ValueError(f"{key}: original mix did not reproduce")
            if checksum(mix.with_suffix(".json")) != checksum(
                Path("synth", key + ".json")
            ):
                raise ValueError(f"{key}: labels changed")
            vocal.write_bytes(vocal_mix(mix, singing(z, names[i])))
            writer.writerow(
                [key, names[i], checksum(mix), checksum(vocal), checksum(guitar)]
            )


if __name__ == "__main__":
    main()
