"""Experimental PC-only accompaniment suggestions; not a guitar stroke transcription.

Uses NumPy already installed on the development PC. No service or upload.
Reads the app's actual pattern catalogue, leaving production/native code unchanged.
"""
import argparse
import json
from pathlib import Path
import re
import subprocess
import time

import numpy as np

SAMPLE_RATE = 8000
HOP = 80


def catalogue():
    source = (Path(__file__).resolve().parents[1] / "src/components/accompaniment-patterns.ts").read_text(encoding="utf-8")
    source = source.split("export const allRhythms =", 1)[0]
    constants = dict(re.findall(r'const (\w+) = "([DUBXA123456-]+)";', source))
    result = []
    for match in re.finditer(r'\{\s*id: "([^"]+)"[\s\S]*?\n  \}', source):
        block = match.group(0)
        pattern_match = re.search(r'pattern: ("[^"]+"|\w+)', block)
        pattern = pattern_match.group(1)
        pattern = pattern.strip('"') if pattern.startswith('"') else constants[pattern]
        division = int(re.search(r'division: (\d+)', block).group(1))
        meter = int(re.search(r'meter: (\d+)', block).group(1))
        result.append({"id": match.group(1), "pattern": pattern, "meter": meter,
                       "division": division, "kind": "picking" if match.group(1).startswith("pick-") else "strum"})
    if len(result) != 24 or any(len(p["pattern"]) % p["division"] for p in result):
        raise ValueError("Catalogue changed: review the PC prototype's catalogue reader")
    return result


def onset_envelope(samples):
    if len(samples) < SAMPLE_RATE * 8 or not np.isfinite(samples).all():
        raise ValueError("Need at least 8 seconds of finite audio")
    # Positive spectral changes emphasise attacks rather than sustained loudness.
    # Chunk the FFT to bound temporary memory for a full song.
    window = np.hanning(512)
    frames = np.lib.stride_tricks.sliding_window_view(samples, 512)[::HOP]
    flux = []
    previous = np.zeros(257)
    for offset in range(0, len(frames), 2048):
        spectra = np.log1p(np.abs(np.fft.rfft(frames[offset:offset + 2048] * window)) * 10)
        changes = np.maximum(0, np.diff(np.vstack((previous, spectra)), axis=0))
        flux.extend(changes.mean(axis=1))
        previous = spectra[-1]
    envelope = np.asarray(flux)
    if np.max(envelope) < 1e-7:
        return np.zeros_like(envelope)
    ceiling = np.quantile(envelope, .99)
    return np.clip(envelope / max(ceiling, 1e-7), 0, 1)


def tempo_candidates(envelope):
    centered = envelope - np.mean(envelope)
    energy = np.dot(centered, centered)
    if energy < 1e-7:
        return []
    size = 1 << (2 * len(centered) - 1).bit_length()
    spectrum = np.fft.rfft(centered, n=size)
    correlation = np.fft.irfft(spectrum * spectrum.conj(), n=size)[:len(centered)]
    correlation /= energy
    # Return several hypotheses: half/double tempo cannot always be resolved.
    candidates = []
    for lag in range(30, 101):  # 60..200 BPM at 100 frames/sec
        if correlation[lag] >= correlation[lag - 1] and correlation[lag] >= correlation[lag + 1]:
            score = float(correlation[lag])
            if score > .08:
                curvature = correlation[lag - 1] - 2 * score + correlation[lag + 1]
                offset = float(.5 * (correlation[lag - 1] - correlation[lag + 1]) / curvature) if abs(curvature) > 1e-9 else 0
                candidates.append({"bpm": round(6000 / (lag + np.clip(offset, -.5, .5)), 1),
                                   "periodicity": round(score, 3)})
    return sorted(candidates, key=lambda item: item["periodicity"], reverse=True)[:3]


def rank_patterns(envelope, bpm, patterns):
    # Smooth attacks over +/-20 ms so small performance/FFT offsets are tolerated.
    envelope = np.maximum.reduce([np.roll(envelope, i) for i in range(-2, 3)])
    suggestions = []
    for pattern in patterns:
        mask = np.array([symbol != "-" for symbol in pattern["pattern"]])
        step_frames = 6000 / bpm / pattern["division"]
        cycle_frames = step_frames * len(mask)
        best = 0.0
        # Scan the cycle phase. This does NOT infer a reliable first beat.
        for phase in np.linspace(0, cycle_frames, min(128, max(16, int(cycle_frames))), endpoint=False):
            positions = phase + np.arange(int((len(envelope) - phase) / step_frames)) * step_frames
            indexes = np.rint(positions).astype(int)
            indexes = indexes[indexes < len(envelope)]
            if len(indexes) < len(mask) * 4:
                continue
            accents = np.array([envelope[indexes[i::len(mask)]].mean() for i in range(len(mask))])
            if mask.all():
                # Dense patterns have no rests to test; attacks alone cannot
                # distinguish DUDU from DDDD or individual picking strings.
                score = 0.0
            else:
                score = float((accents[mask].mean() - accents[~mask].mean()) /
                              max(float(accents.mean()), .05))
            best = max(best, score)
        suggestions.append({**pattern, "rhythmicContrast": round(best, 3)})
    return sorted(suggestions, key=lambda item: item["rhythmicContrast"], reverse=True)


def analyze_samples(samples):
    envelope = onset_envelope(samples)
    tempos = tempo_candidates(envelope)
    if not tempos:
        return {"status": "insufficient_rhythmic_evidence", "tempoCandidates": [], "suggestions": []}
    ranked = rank_patterns(envelope, tempos[0]["bpm"], catalogue())
    return {"status": "experimental_accompaniment_suggestions", "tempoCandidates": tempos,
            "suggestions": {kind: [p for p in ranked if p["kind"] == kind and p["rhythmicContrast"] > .05][:3]
                            for kind in ("strum", "picking")},
            "limitations": ["Not a transcription of the original guitar part",
                            "Up/down strokes, muted strokes and string choices are not identified",
                            "Meter, first beat and half/double tempo need listening confirmation",
                            "A full mix includes drums, vocals and other instruments",
                            "Rhythmic contrast is a ranking metric, not a confidence probability"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    args = parser.parse_args()
    if not args.audio.is_file() or args.output.exists() or args.audio.resolve() == args.output.resolve():
        parser.error("Need an existing audio file and a new output path")
    started = time.monotonic()
    pcm = subprocess.run([args.ffmpeg, "-nostdin", "-v", "error", "-i", str(args.audio.resolve()),
                          "-t", "901", "-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "s16le", "pipe:1"],
                         capture_output=True, check=True, timeout=60).stdout
    if len(pcm) > 900 * SAMPLE_RATE * 2:
        parser.error("Maximum duration is 15 minutes")
    result = analyze_samples(np.frombuffer(pcm, dtype="<i2").astype(float) / 32768)
    result["elapsedSeconds"] = round(time.monotonic() - started, 3)
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(result, output, ensure_ascii=False, indent=2)
        output.write("\n")
    print(json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
