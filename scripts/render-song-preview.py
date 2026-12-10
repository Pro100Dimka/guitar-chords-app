"""Audition a shared app accompaniment plan with the app's recorded strings.

Desktop reference render; not a recording of native iPhone playback. No upload.
"""
import argparse
import json
from pathlib import Path
import subprocess

import numpy as np
from audio_asset_codec import unpack_audio

RATE = 22050


def trim_guitar_lead_in(data):
    window = 44
    limit = min(len(data), round(.085 * RATE))
    energy = np.convolve(data[:limit].astype(np.float64) ** 2, np.ones(window))[:limit]
    peak = energy.max(initial=0)
    if not peak:
        return data
    onset = int(np.argmax(energy >= peak * .01))
    return data[max(0, onset - 2 * window):]


def render(plan, bank, ffmpeg):
    duration = plan["duration"]
    if not 1 <= duration <= 900 or len(plan["events"]) > 20000:
        raise ValueError("Invalid preview plan size")
    mix = np.zeros((int((duration + 2) * RATE), 2), dtype=np.float32)
    decoded, pitched = {}, {}
    active = {}
    last_chord = None
    chord_start = 0

    def voice(note, soft):
        source = min(bank["samples"], key=lambda s: abs(s["midi"] - note["midi"]) + (0 if s["string"] == note["string"] else 1000))
        key = (source["string"], source["midi"], soft)
        if key not in decoded:
            data = subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-i", "pipe:0", "-ac", "1", "-ar", str(RATE),
                                   "-f", "f32le", "pipe:1"], input=unpack_audio(source["soft" if soft else "medium"]),
                                  capture_output=True, check=True, timeout=15).stdout
            decoded[key] = trim_guitar_lead_in(np.frombuffer(data, dtype="<f4"))
        pitch_key = (*key, note["midi"])
        if pitch_key not in pitched:
            original = decoded[key]
            source_midi = source.get("softMidi" if soft else "mediumMidi", source["midi"])
            ratio = 2 ** ((note["midi"] - source_midi) / 12)
            times = np.arange(min(int(len(original) / ratio), RATE * 6)) * ratio
            pitched[pitch_key] = np.interp(times, np.arange(len(original)), original).astype(np.float32)
        return pitched[pitch_key]

    def damp(string, when):
        previous = active.pop(string, None)
        if previous is None:
            return
        start, end, contribution = previous
        first = max(0, when - start)
        if first >= len(contribution):
            return
        remaining = len(contribution) - first
        envelope = np.zeros(remaining, dtype=np.float32)
        fade = min(remaining, int(.16 * RATE))
        envelope[:fade] = .5 + .5 * np.cos(np.linspace(0, np.pi, fade))
        mix[start + first:end] -= contribution[first:] * (1 - envelope[:, None])

    for event in plan["events"]:
        time, hit = event["time"], event["hit"]
        notes = event["notes"]
        if not notes:
            continue
        track = event.get("track", 0)
        if event["chord"] != last_chord:
            boundary = int(time * RATE)
            fade_start = max(chord_start, boundary - int(.012 * RATE))
            fade = boundary - fade_start
            if fade:
                envelope = .5 + .5 * np.cos(np.linspace(0, np.pi, fade))
                mix[fade_start:boundary] *= envelope[:, None]
            # Includes voices from earlier hits already fading on the same
            # strings, not only the most recent contribution per string.
            mix[boundary:] = 0
            active.clear()
            chord_start = boundary
        elif hit == "X":
            for key in list(active):
                if key[0] == track:
                    damp(key, int(time * RATE))
        last_chord = event["chord"]
        if hit in ("B", "A"):
            bass = min(notes, key=lambda n: n["midi"])
            alternate = next((n for n in notes if n["string"] == 2 and n != bass), None)
            alternate = alternate or next((n for n in notes if n["string"] <= 2 and n != bass), bass)
            selected = [bass if hit == "B" else alternate]
        elif hit.isdigit():
            selected = [n for n in notes if n["string"] == 6 - int(hit)]
        else:
            selected = list(reversed(notes))[:3] if hit == "U" else notes
        soft = hit == "U" or any(c.isdigit() for c in event["pattern"])
        for index, note in enumerate(selected):
            sweep = .014 if hit == "S" else .037 if hit == "U" else .065
            offset = 0 if event["chord"] == "tab" else index / max(1, len(selected) - 1) * sweep
            start = int((time + offset) * RATE)
            key = (track, note["string"])
            damp(key, start)
            sample = voice(note, soft).copy()
            if "duration" in note:
                sample = sample[:max(1, round(note["duration"] * RATE))]
                fade = min(len(sample), round(.012 * RATE))
                sample[-fade:] *= np.linspace(1, 0, fade)
            if hit == "X":
                sample *= np.exp(-np.arange(len(sample)) / (RATE * .025))
            strength = .9 if event["position"] == 0 else .6 if hit == "U" else .76
            gain = .5 / np.sqrt(max(1, len(selected))) * strength
            sample *= gain
            end = min(len(mix), start + len(sample))
            sample = sample[:max(0, end - start)]
            pan = .15 + .7 * note["string"] / 5
            contribution = sample[:, None] * np.array([np.sqrt(1-pan), np.sqrt(pan)])
            mix[start:end] += contribution
            active[key] = (start, end, contribution)
    peak = float(np.max(np.abs(mix)))
    if peak < 1e-7:
        raise ValueError("Preview contains no audible events")
    mix *= min(4, .89 / peak)
    return mix


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plan", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Output must be new")
    plan = json.loads(args.plan.read_text(encoding="utf-8"))
    bank = json.loads((Path(__file__).resolve().parents[1] / "assets/guitar-bank.json").read_text())
    mix = render(plan, bank, args.ffmpeg)
    subprocess.run([args.ffmpeg, "-nostdin", "-v", "error", "-n", "-f", "f32le", "-ar", str(RATE), "-ac", "2", "-i", "pipe:0",
                    "-codec:a", "libmp3lame", "-b:a", "160k", str(args.output)],
                   input=mix.astype("<f4").tobytes(), check=True, timeout=60)
    print(json.dumps({"output": str(args.output), "duration": len(mix)/RATE,
                      "events": len(plan["events"]), "peak": float(np.max(np.abs(mix))) }))


if __name__ == "__main__":
    main()
