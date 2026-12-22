"""Evaluate two real GuitarSet performances from local mono.zip and annotation.zip.

Run once per stereo layout. References enter only after the two tracks have
been transcribed. These measures concern pitch and attack, not note release.
"""

import argparse
import io
import json
import zipfile

import numpy as np
import soundfile as sf
from direct_guitar import arrange, load_model, observe, torch
from tonal_context import context

LAYOUTS = {
    "wide": ((1, 0.35), (0.35, 1)),
    "reverse": ((0.48, 1), (1, 0.18)),
    "mono": ((1, 1), (1, 1)),
}


def pairs(names, offset=0):
    """Pair distinct performers playing the same held-out backing."""
    backing = sorted(
        {
            key.split("_")[1]
            for key in names
            if key.endswith("_comp_mic.wav")
            and key.split("_")[1].split("-")[0].endswith("3")
        }
    )
    for i, s in enumerate(backing):
        yield [
            f"{(i + j + offset) % 6:02d}_{s}_{role}"
            for j, role in enumerate(("comp", "solo"))
        ]


def common(a, b):
    left = sorted(a)
    count = 0
    for t, p in sorted(b):
        for i, (u, q) in enumerate(left):
            if u > t + 0.05:
                break
            if p == q and abs(t - u) <= 0.05:
                left.pop(i)
                count += 1
                break
    return count


def score(ref, out):
    notes = [[(t, p) for t, _, p, *_ in part] for _, part in out]
    while len(notes) < 2:
        notes.append([])
    direct = common(ref[0], notes[0]) + common(ref[1], notes[1])
    swapped = common(ref[0], notes[1]) + common(ref[1], notes[0])
    return np.array(
        [
            len(ref[0]) + len(ref[1]),
            len(notes[0]) + len(notes[1]),
            common(ref[0] + ref[1], notes[0] + notes[1]),
            max(direct, swapped),
            direct,
        ]
    )


def read_audio(archive, key):
    a, sr = sf.read(io.BytesIO(archive.read(key + "_mic.wav")), dtype="float32")
    if sr != 44100 or a.ndim != 1 or a.std() == 0:
        raise ValueError(key)
    return a * 0.08 / a.std()


def reference(archive, key):
    labels = json.loads(archive.read(key + ".jams"))
    return [
        (d["time"], round(d["value"]))
        for a in labels["annotations"]
        if a["namespace"] == "note_midi"
        for d in a["data"]
    ]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("audio")
    parser.add_argument("annotations")
    parser.add_argument("--layout", choices=LAYOUTS, default="wide")
    parser.add_argument("--player-offset", type=int, default=0, choices=range(6))
    parser.add_argument("--singles", action="store_true")
    args = parser.parse_args()
    torch.set_num_threads(2)
    model = load_model()
    scores = []
    with (
        zipfile.ZipFile(args.audio) as audio,
        zipfile.ZipFile(args.annotations) as labels,
    ):
        for keys in pairs(audio.namelist(), args.player_offset):
            if args.singles:
                for key in keys:
                    signal = read_audio(audio, key)
                    obs = observe(np.column_stack((signal, signal)), model)
                    ctx = context(obs["stereo"])
                    parts = len(arrange(obs, ctx)) if ctx is not None else 0
                    scores.append(parts)
                    print(key, parts, flush=True)
                continue
            signals = [read_audio(audio, k) for k in keys]
            n = max(map(len, signals))
            samples = np.array([np.pad(a, (0, n - len(a))) for a in signals])
            stereo = (np.array(LAYOUTS[args.layout], dtype="f") @ samples).T
            obs = observe(stereo, model)
            ctx = context(obs["stereo"])
            out = arrange(obs, ctx) if ctx is not None else []
            scores.append(score([reference(labels, k) for k in keys], out))
            print(keys, scores[-1], flush=True)
    if not scores:
        raise ValueError("No paired recordings")
    if args.singles:
        print("One part / total", scores.count(1), len(scores))
        return
    totals = np.sum(scores, axis=0)
    print("Reference, predicted, matched, best assignment, fixed roles", totals)
    print(
        "F1 (%) overall / best assignment / fixed roles",
        np.round(200 * totals[2:] / sum(totals[:2]), 2),
    )


if __name__ == "__main__":
    main()
