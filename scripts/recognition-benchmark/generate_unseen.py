"""Reproducible independent compositions for a frozen audio-to-tab pipeline.

python generate_unseen.py unseen
Each composition is rendered once. Feed only mono/*.pcm (16 kHz PCM16 LE) to
run_routes.analyze, or use stereo/*.wav to inspect channel behavior separately.
The dry combined guitar bus is a diagnostic reference, never an input feature.
The reference onset, physical release and written duration are separate quantities.
"""

import argparse
import csv
import hashlib
import json
import wave
from pathlib import Path

import numpy as np

RATE = 16000
METERS = [(2, 4), (3, 4), (4, 4), (5, 4), (6, 8), (7, 8), (9, 8), (12, 8)]
TEMPOS = [40, 73, 94, 111, 129, 154, 187, 240, 62, 88, 105, 123, 141, 166, 205, 228]
# Sounding MIDI pitches from low to high strings.
VOICINGS = {
    "G:maj": [43, 47, 50, 55, 62, 67],
    "D:maj": [50, 57, 62, 66],
    "E:min": [40, 47, 52, 55, 59, 64],
    "C:maj": [48, 52, 55, 60, 64],
    "B:min": [47, 54, 59, 62, 66],
    "A:min": [45, 52, 57, 60, 64],
}


def string_tone(rng, pitch, length, color):
    """Inharmonic partials with position-dependent combs and individual decay."""
    t = np.arange(max(1, round(length * RATE))) / RATE
    f = 440 * 2 ** ((pitch - 69) / 12)
    position = rng.uniform(0.11, 0.24)
    sound = np.zeros_like(t)
    for partial in range(1, 17):
        frequency = partial * f * np.sqrt(1 + color * 0.000032 * partial**2)
        if frequency >= RATE * 0.47:
            break
        amplitude = np.sin(np.pi * position * partial) / partial ** (1.5 - 0.6 * color)
        phase = 2 * np.pi * frequency * t + rng.uniform(-0.35, 0.35)
        decay = np.exp(-t * (1.5 + partial * (1.1 - 0.55 * color)))
        sound += amplitude * decay * np.sin(phase)
    sound += rng.normal(0, 0.055, len(t)) * np.exp(-160 * t)
    gate = np.minimum(1, t / 0.002) * np.clip((length - t) / 0.014, 0, 1)
    return gate * np.tanh(sound * (0.8 + color))


def render(index, root):
    rng = np.random.default_rng(382271 + 7919 * index)
    name = f"U{index + 1:02d}"
    n, d = METERS[index % 8]
    tempo = TEMPOS[index]
    changing = index >= 8 and index % 2 == 0
    pickup = index % 3 == 1
    pause = index % 4 in (2, 3)
    two = index % 4 in (1, 2)
    noise = [0, 0.001, 0.004, 0.009][(index // 2) % 4]
    echo = index % 3 != 0
    compression = index % 5 in (1, 2, 4)
    singing = index % 3 == 2
    pan = [0.0, 0.45, 0.90, 0.15][(index // 3) % 4]
    color = rng.uniform(0.06, 0.94)
    lead_in = [0, 0.26, 1.35, 0.07, 2.5][index % 5]
    tail = [0.025, 0.94, 2.4, 0.32][index % 4]
    clock = lead_in
    parts = []
    ref = {k: [] for k in ("bars", "meters", "chords", "notes", "technique")}
    if not changing:
        ref["tempo"] = tempo
    order = rng.permutation(list(VOICINGS)).tolist()
    for bar in range(-int(pickup), 7):
        count, unit = METERS[(index + 3) % 8] if changing and 3 <= bar <= 4 else (n, d)
        local_bpm = tempo * (1 + 0.027 * max(0, bar) if changing else 1)
        q = 60 / local_bpm
        width = (1 if bar < 0 else count) * 4 / unit
        chord = order[bar % len(order)]
        quiet = pause and bar == 3
        if bar >= 0:
            ref["bars"].append(clock)
        end = clock + width * q
        ref["meters"].append([clock, end, [count, unit]])
        ref["chords"].append([clock, end, "N" if quiet else chord])
        if not quiet:
            style = "strum" if (max(0, bar) // 2 + index) % 2 else "picking"
            ref["technique"].append([clock, end, style])
            parts.append((clock, q, width, chord, style, bar))
        clock = end

    samples = round((clock + tail) * RATE)
    guitars = np.zeros((samples, 2))
    band = np.zeros_like(guitars)
    level = rng.uniform(0.60, 1.0)

    def add(bus, at, signal, position=0.0):
        start = round(at * RATE)
        gains = np.sqrt([1 - position, 1 + position])
        bus[start : start + len(signal)] += signal[:, None] * gains

    for start, q, width, chord, style, bar in parts:
        pitches = VOICINGS[chord]
        # The integer clock has 24 ticks per quarter. Draw independent
        # attack spacings including off-beats and triplet subdivisions.
        ticks = round(24 * width)
        points = [6 if index % 2 and bar in (1, 4) else 0]
        while points[-1] < ticks:
            choices = [8, 8, 16] if (index + bar) % 5 == 0 else [6, 12, 12, 18, 24]
            points.append(min(ticks, points[-1] + int(rng.choice(choices))))
        for number, (a, b) in enumerate(zip(points, points[1:])):
            length = (b - a) / 24
            onset = start + a / 24 * q
            if style == "strum":
                sweep = pitches if number % 2 == 0 else pitches[::-1]
            else:
                sweep = [pitches[int(rng.integers(len(pitches)))]] if number else [pitches[0]]
            gate = rng.uniform(0.59 if bar == 2 else 0.8, 0.98)
            delay = min(rng.uniform(0.003, 0.007), q * length / (3 * len(sweep)))
            for j, pitch in enumerate(sweep):
                at = onset + delay * j
                physical = q * length * gate - delay * j
                tone = string_tone(rng, pitch, physical, color)
                add(guitars, at, level * tone / np.sqrt(len(sweep)), -pan)
                ref["notes"].append([at, at + physical, pitch, length, 0])

        if two and bar >= 0:
            for tick in range(6, ticks, 18):
                at = start + q * tick / 24
                length = min(12, ticks - tick) / 24
                pitch = int(rng.choice(pitches[-3:])) + 12
                physical = length * q * 0.91
                add(guitars, at, 0.58 * string_tone(rng, pitch, physical, 1 - color), pan)
                ref["notes"].append([at, at + physical, pitch, length, 1])

        if index % 4 != 0:
            for beat in range(0, ticks, 24):
                at = start + q * beat / 24
                span = min(1, (ticks - beat) / 24) * q
                bass = string_tone(rng, pitches[0] - 12, span * 0.83, 0.04)
                add(band, at, 0.5 * bass)
                t = np.arange(round(min(0.13, span) * RATE)) / RATE
                drum = np.sin(2 * np.pi * (58 * t - 1.4 * np.exp(-31 * t)))
                drum += rng.normal(0, 0.24, len(t))
                add(band, at, (0.68 if not beat else 0.29) * drum * np.exp(-38 * t))
        if singing:
            t = np.arange(round(width * q * RATE)) / RATE
            pitch = int(rng.choice(pitches[1:])) + 5
            phase = 2 * np.pi * 440 * 2 ** ((pitch - 69) / 12) * t
            phase += 0.7 * np.sin(2 * np.pi * 5.3 * t)
            voice = np.sin(phase) + 0.35 * np.sin(phase * 3) + 0.2 * np.sin(phase * 4)
            add(band, start, 0.27 * voice * np.sin(np.pi * t / (width * q)))

    mix = guitars + band
    if echo:
        for delay, weight in [(0.031, 0.14), (0.079, 0.09), (0.153, 0.05)]:
            lag = round(delay * RATE)
            mix[lag:] += weight * mix[:-lag, ::-1]
    if noise:
        mix += rng.normal(0, noise, mix.shape)
    if compression:
        mix = np.tanh(1.7 * mix)
    scale = 29500 / max(np.abs(mix).max(), np.abs(guitars).max())
    stereo = np.rint(mix * scale).astype("<i2")
    mono = np.rint(stereo.mean(axis=1)).astype("<i2").tobytes()
    with wave.open(str(root / "stereo" / (name + ".wav")), "wb") as out:
        out.setparams((2, 2, RATE, samples, "NONE", ""))
        out.writeframes(stereo.tobytes())
    (root / "mono" / (name + ".pcm")).write_bytes(mono)
    dry = np.rint(guitars.mean(axis=1) * scale).astype("<i2")
    (root / "dry" / (name + ".pcm")).write_bytes(dry.tobytes())
    ref["notes"].sort()
    (root / "refs" / (name + ".json")).write_text(json.dumps(ref))
    return dict(
        id=name, bpm=tempo, meter=f"{n}/{d}", changes=changing, pickup=pickup,
        rest_bar=pause, guitars=1 + int(two), synthetic_voice=singing,
        color=color, pan=pan, noise=noise, room=echo, compression=compression,
        lead_s=lead_in, tail_s=tail, seconds=samples/RATE,
        pcm_sha256=hashlib.sha256(mono).hexdigest(),
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    root = parser.parse_args().output
    for folder in ["stereo", "mono", "dry", "refs"]:
        (root / folder).mkdir(exist_ok=False, parents=True)
    rows = [render(i, root) for i in range(len(TEMPOS))]
    with (root / "manifest.csv").open("w", newline="") as out:
        writer = csv.DictWriter(out, fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows(rows)
