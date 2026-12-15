"""Independent synthetic regression material; no app code or presets imported.
Each 24-bar piece has bass, drums, a rhythm guitar and a second lead guitar.
All sections, including the solo, have a labelled rhythm-guitar technique.
"""

import csv
import json
from pathlib import Path

import numpy as np

RATE = 16000
METERS = [(2, 4), (3, 4), (4, 4), (5, 4), (6, 8), (7, 8), (12, 8)]
SECTIONS = ["intro", "verse", "chorus", "break", "solo", "ending"]
VOICINGS = {
    "E:min": (40, 47, 52, 55, 59, 64),
    "G:maj": (43, 47, 50, 55, 59, 67),
    "C:maj": (48, 52, 55, 60, 64),
    "D:maj": (50, 57, 62, 66),
    "A:min": (45, 52, 57, 60, 64),
    "B:7": (47, 51, 57, 59, 66),
    "E:maj": (40, 47, 52, 56, 59, 64),
    "A:maj": (45, 52, 57, 61, 64),
    "F:maj": (41, 48, 53, 57, 60, 65),
    "D:min": (50, 57, 62, 65),
}
PALETTES = [
    ["E:min", "C:maj", "G:maj", "D:maj", "A:min", "B:7"],
    ["A:min", "F:maj", "C:maj", "G:maj", "D:min", "E:maj"],
    ["A:maj", "D:maj", "E:maj", "B:7"],
]


def make_piece(index, dest=Path("synth"), guitar_dir=None):
    rng = np.random.default_rng(97_127 + index)
    genre = ["pop", "rock", "metal"][index % 3]
    bpm = [91.75, 118.4, 151.1][index % 3] + rng.uniform(-6, 6)
    variable = index >= len(METERS)
    meter = METERS[index % len(METERS)]
    key = f"S{index + 1:02d}_{genre}_{meter[0]}-{meter[1]}" + (
        "_changing" if variable else ""
    )
    palette = PALETTES[index % 3]
    motif = [palette[0], *rng.choice(palette[1:], 3, replace=False)]
    intro = rng.uniform(0.12, 0.94)
    bars = []
    meters = []
    chords = []
    sections = []
    techniques = []
    notes = []
    rhythm = []
    lead = []
    drums = []
    bass = []
    t = intro
    for s, name in enumerate(SECTIONS):
        start = t
        picking = (s in (0, 3, 5)) ^ (index % 4 == 1)
        for k in range(4):
            n, d = (
                METERS[(index + 2) % len(METERS)] if variable and s in (2, 3) else meter
            )
            rate = bpm * ([1, 1.04, 0.88, 1.08, 1.16, 0.92][s] if variable else 1)
            q = 60 / rate
            length = n * 4 / d
            stop = t + length * q
            bars.append(t)
            meters.append((t, stop, [n, d]))
            cn = motif[(k + int(s in (2, 4))) % 4] if s != 5 or k < 3 else motif[0]
            pitches = VOICINGS[cn]
            if genre == "metal":
                low = pitches[0]
                pitches = (low, low + 7, low + 12)
                cn = cn.split(":")[0] + ":(1,5)"
            chords.append((t, stop, cn))
            for pulse in range(int(2 * length)):
                strong = pulse == 0
                grouped = pulse % (3 if d == 8 and n % 3 == 0 else 2) == 0
                cur = t + pulse * q / 2
                drums.append(
                    (
                        cur,
                        "kick" if strong else "snare" if grouped else "hat",
                        1.0 if strong else 0.52 if grouped else 0.21,
                    )
                )
                if strong or grouped:
                    bass.append(
                        (cur, pitches[0] - 12, min(0.86 * q, stop - cur - 0.01))
                    )
            if picking:
                pattern = (
                    [0, 2, 1, 3, 1, 2, 4, 2] if index % 2 else [0, 1, 3, 2, 4, 2, 3, 1]
                )
                for j in range(int(length * 2)):
                    p = pitches[pattern[j % len(pattern)] % len(pitches)]
                    when = t + j * 0.5 * q
                    dur = min(0.94 * q if j % 4 == 0 else 0.45 * q, stop - when - 0.01)
                    rhythm.append((when, p, dur, 0.5, 1.0))
            else:
                steps = int(length * 2)
                positions = [
                    j
                    for j in range(steps)
                    if j == 0 or (j % 4 != 1 if genre != "metal" else j % 3 != 2)
                ]
                for j, next_j in zip(positions, positions[1:] + [steps]):
                    sweep = pitches if j % 2 == 0 else pitches[-3:][::-1]
                    for i, p in enumerate(sweep):
                        delay = i * 0.005
                        when = t + j * 0.5 * q + delay
                        nq = (next_j - j) * 0.5
                        dur = nq * q * (0.65 if genre == "metal" else 0.94) - delay
                        rhythm.append((when, p, dur, nq, 0.65 if j % 2 else 0.88))
            if name == "solo" or name == "chorus" and k % 2 == 1:
                for j in range(int(length * 2)):
                    p = int(rng.choice(pitches[-3:])) + 12
                    lead.append((t + j * 0.5 * q, p, 0.43 * q, 0.5, 0.85))
            t = stop
        sections.append((start, t, name))
        techniques.append((start, t, "picking" if picking else "strum"))
    size = round((t + 0.18) * RATE)
    mix = np.zeros(size)

    def add(bus, onset, signal):
        i = round(onset * RATE)
        bus[i : i + len(signal)] += signal[: size - i]

    def pluck(midi, dur):
        time = np.arange(round(dur * RATE)) / RATE
        freq = 440 * 2 ** ((midi - 69) / 12)
        x = np.zeros_like(time)
        for i in range(1, 11):
            f = freq * i * (1 + 0.00004 * i * i)
            if f >= RATE * 0.48:
                break
            x += (
                np.sin(2 * np.pi * f * time + rng.uniform(-0.25, 0.25))
                * np.exp(-(1.6 + i * 0.6) * time)
                / i**1.15
            )
        x += rng.normal(0, 0.075, len(x)) * np.exp(-220 * time)
        return (
            x
            * np.minimum(1, time / 0.002)
            * np.minimum(1, np.maximum(0, (dur - time) / 0.018))
        )

    for lane, items in enumerate([rhythm, lead]):
        bus = np.zeros_like(mix)
        for onset, pitch, duration, q_len, volume in items:
            add(bus, onset, volume * pluck(pitch, duration))
            notes.append((onset, onset + duration, int(pitch), q_len, lane))
        drive = [0.33, 1.12, 2.4][index % 3]
        mix += np.tanh(drive * bus) / drive
    if guitar_dir is not None:
        guitars = mix.copy()
    for onset, pitch, duration in bass:
        add(mix, onset, 0.54 * pluck(pitch, duration))
    for onset, kind, weight in drums:
        time = np.arange(round(0.18 * RATE)) / RATE
        signal = (
            np.sin(2 * np.pi * (53 * time - 2.1 * np.exp(-36 * time)))
            if kind == "kick"
            else rng.normal(size=len(time))
        )
        add(mix, onset, weight * signal * np.exp(-time * (70 if kind == "hat" else 30)))
    pcm = (mix / max(1, np.max(np.abs(mix))) * 29200).astype("<i2")
    if guitar_dir is not None:
        stem = guitars / max(1, np.max(np.abs(mix))) * 29200
        if np.max(np.abs(stem)) > 32767:
            raise OverflowError("Clipped guitar stem")
        (guitar_dir / (key + ".pcm")).write_bytes(stem.astype("<i2").tobytes())
    ref = {
        "notes": sorted(notes),
        "bars": bars,
        "meters": meters,
        "chords": chords,
        "technique": techniques,
        "sections": sections,
    }
    if not variable:
        ref["tempo"] = bpm
    (dest / (key + ".pcm")).write_bytes(pcm.tobytes())
    (dest / (key + ".json")).write_text(json.dumps(ref))
    return [
        key,
        "test",
        genre,
        "/".join(map(str, meter)),
        variable,
        len(bars),
        len(pcm) / RATE,
    ]


if __name__ == "__main__":
    Path("synth").mkdir(exist_ok=True)
    rows = [make_piece(i) for i in range(14)]
    with open("synth.tsv", "w") as f:
        w = csv.writer(f, delimiter="\t")
        w.writerow(
            ["id", "split", "style", "initial_meter", "variable", "bars", "seconds"]
        )
        w.writerows(rows)
