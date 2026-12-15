"""Stereo experiments. Keep labels and stems outside the recognition process.

The two source archives use CC BY 4.0. See SPATIAL.md for attribution.
Choose performances by split and fixed index, not by recognition quality.
"""

import argparse
import csv
import json
import wave
import zipfile
from pathlib import Path

import numpy as np
from prepare_routes import singing, checksum
from vocal_leakage import voice_notes

RATE = 16000


def normalize(signal):
    return signal / max(1e-8, np.mean(signal**2) ** 0.5)


def render(gset, references, archive, dest):
    with Path(__file__).with_name("inputs.csv").open() as f:
        rows = {r["id"]: r for r in csv.DictReader(f) if r["dataset"] == "GuitarSet"}
    voices = sorted(s for s in archive.namelist() if s.startswith("Audio/") and s.endswith(".wav"))
    for split, offset in (("train", 14), ("test", 22)):
        keys = sorted(k for k, r in rows.items() if r["split"] == split and k.endswith("_comp"))
        for i, scene in enumerate(("center", "left", "right", "exchange", "two", "room", "wide-voice", "three")):
            key = keys[(i * 13 + 1) % len(keys)]
            label = f"{split}-{scene}"
            folder = dest / label
            folder.mkdir(parents=True, exist_ok=False)
            refs = json.loads((references / (key + ".json")).read_text())
            length = int(rows[key]["samples_at_16000"])
            t = np.arange(length) / RATE
            duration = length / RATE
            fade = np.clip((t / duration - .18) * 30, 0, 1)
            pan = np.full(length, [0., .67, -.72, 0., .75, -.45, 0., .8][i])
            if scene == "exchange":
                pan = fade * .75 - np.clip((t / duration - .65) * 30, 0, 1) * 1.45
            tracks = [(key, pan, 1.)]
            if scene in ("two", "three"):
                tracks.append((key[:-4] + "solo", -.74, .82))
            if scene == "three":
                alt = str((int(key[:2]) + 1) % 6).zfill(2) + key[2:-4] + "solo"
                tracks.append((alt, 0., .8))
            ref = []
            g = np.zeros(length)
            side = np.zeros(length)
            for j, (name, location, level) in enumerate(tracks):
                file = gset / (name + ".pcm")
                if checksum(file) != rows[name]["pcm_sha256"]:
                    raise ValueError(f"Unexpected input {name}")
                x = normalize(np.fromfile(file, "<i2").astype(float)) * level
                x = np.pad(x[:length], (0, max(0, length - len(x))))
                g += x
                side += x * location
                notes = json.loads((references / (name + ".json")).read_text())["notes"]
                ref.extend([a, min(b, duration), p, None, j] for a, b, p in notes if a < duration)
            voice = voices[offset + i]
            phrase = singing(archive, voice)
            v = normalize(np.resize(phrase, length)) * fade * .93
            # Different pitch registers, and accented transients on the quarter pulse.
            bass = np.zeros(length)
            keys_audio = np.zeros(length)
            drums = np.zeros(length)
            rng = np.random.default_rng(311 + i)
            labels = {"bass": [], "keys": []}
            for j, onset in enumerate(refs["bars"]):
                beat = 60 / refs["tempo"]
                for b in range(4):
                    at = onset + b * beat
                    start = round(at * RATE)
                    if start >= length or fade[start] == 0:
                        continue
                    w = slice(start, start + int(beat * RATE))
                    u = t[w] - at
                    drums[w] += np.exp(-25 * u) * (rng.normal(size=len(u)) + np.sin(370 * u))
                    if b % 2:
                        continue
                    for k, src, pitch in [("bass", bass, 30 + j % 7), ("keys", keys_audio, 69 - j % 5)]:
                        if k == "keys" and i < 3:
                            continue
                        w = slice(start, start + int(1.8 * beat * RATE))
                        u = t[w] - at
                        phase = 2 * np.pi * 440 * 2 ** ((pitch - 69) / 12) * u
                        src[w] += np.exp(-3 * u) * sum(np.sin(phase * h * (1 + (.00023 if k == "keys" else 0) * h*h)**.5)/h for h in range(1, 7))
                        labels[k].append([at, at + 1.8 * beat, pitch])
            bed = normalize(bass) * .55 + normalize(drums) * .35 + normalize(keys_audio) * .38
            if scene == "room":
                side += np.pad(g[:-1211], (1211, 0)) * .35
            side += (.65 if scene == "wide-voice" else .012) * v
            mid = g + bed + v
            lr = np.stack((mid + side, mid - side), axis=1)
            gain = 29000 / np.abs(lr).max()
            with wave.open(str(folder / "input.wav"), "wb") as f:
                f.setparams((2, 2, RATE, 0, "NONE", "NONE"))
                f.writeframes(np.rint(lr * gain).astype("<i2").tobytes())
            for name, x in [("guitar", g), ("instrumental", g + bed)]:
                np.clip(np.rint(x * gain), -32768, 32767).astype("<i2").tofile(folder / (name + ".pcm"))
            labels.update(voice=voice_notes(archive, voice, len(phrase) / RATE, duration, "A1"),
                          notes=sorted(ref), takes=[row[0] for row in tracks], singer=voice,
                          bars=refs["bars"], tempo=refs["tempo"])
            (folder / "labels.json").write_text(json.dumps(labels))


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    for field in ("gset", "references", "vocadito", "dest"):
        p.add_argument(field, type=Path)
    args = p.parse_args()
    with zipfile.ZipFile(args.vocadito) as z:
        render(args.gset, args.references, z, args.dest)
