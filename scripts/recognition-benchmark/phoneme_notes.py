"""FreeTune adapter for the vendored ICASSP 2023 phoneme transcription pipeline."""
from dataclasses import dataclass
import hashlib

import numpy as np
from vocal_score import PPQ, RATE, rhythmic_bounds


def _singing_bounds(bounds, seconds, ticks):
    """Keep distinct note and rest edges at least one MusicXML 64th apart."""
    pairs = rhythmic_bounds(bounds, seconds, ticks)
    if not bounds:
        return pairs
    times, first, inverse = np.unique(np.ravel(bounds), return_index=True, return_inverse=True)
    edges = pairs.ravel()[first]
    collapsed = np.diff(edges) <= 0
    if not collapsed.any():
        return pairs

    from scipy.optimize import isotonic_regression

    # Use measured timing to break ties, keeping other snapped edges as targets.
    step = PPQ // 16
    affected = np.r_[collapsed, False] | np.r_[False, collapsed]
    targets = np.where(affected, np.interp(times, seconds, ticks), edges) / step
    # Subtracting the required spacing turns strict order into nondecreasing
    # order. Fit whole runs together so moving one edge cannot erase its neighbour.
    offsets = np.arange(len(times))
    room = ticks[-1] // step - offsets[-1]
    if room < 0:
        raise ValueError("Vocal boundaries exceed the available 64th-note grid")
    fitted = isotonic_regression(targets - offsets).x
    slots = np.rint(np.clip(fitted, 0, room)).astype(int) + offsets
    return (slots[inverse] * step).reshape(-1, 2)


@dataclass
class Singing:
    audio: np.ndarray
    notes: list

    def events(self, grid):
        times = [t for bar in grid["bars"] for t in bar["beats"][:-1]]
        times.append(grid["bars"][-1]["beats"][-1])
        ticks = np.arange(len(times))*grid["pulseTicks"]
        notes = [(a, b, key) for a, b, key in self.notes if b > a]
        pairs = _singing_bounds([(a, b) for a, b, _ in notes], times, ticks)
        events = []
        for (a, b, key), (start, end) in zip(notes, pairs, strict=True):
            # Only transpose when the melody exceeds the guitar's fretboard.
            while key > 88:
                key -= 12
            while key < 28:
                key += 12
            events.append(dict(tick=int(start), ticks=int(end-start), midi=key,
                               start=a, end=b, velocity=100))
        return events


def transcribe(voice):
    """Run upstream infer.py on in-memory mono PCM instead of a temporary WAV."""
    import librosa
    import torch
    from third_party.phoneme_ast.phn_ast.model import TranscriptionModel
    from third_party.phoneme_ast.phn_ast.decoding import FramewiseDecoder
    from vocal_boundaries import SHA256, WEIGHTS

    with WEIGHTS.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != SHA256:
            raise ValueError("Unexpected phoneme note checkpoint")
        stream.seek(0)
        checkpoint = torch.load(stream, map_location="cpu", weights_only=True)
    config = checkpoint["config"]
    if config["sample_rate"] != RATE:
        raise ValueError("Unexpected vocal sample rate")
    audio = librosa.resample(voice, orig_sr=44100, target_sr=RATE)
    if len(audio) < config["win_length"] or not np.any(audio):
        return Singing(audio, [])
    model = TranscriptionModel(config)
    model.load_state_dict(checkpoint["model_state_dict"])
    del checkpoint
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model.to(device).eval()
    signal = torch.from_numpy(audio).float().unsqueeze(0).to(device)
    decoder = FramewiseDecoder(config)
    with torch.no_grad():
        prediction = model(signal)
        pitches, intervals = decoder.decode(prediction, audio=signal)
    scale = config["hop_length"]/RATE
    # The upstream decoder emits MIDI 0 for unvoiced intervals.
    notes = [(a*scale, min(b*scale, len(audio)/RATE), round(key))
             for key, (a, b) in zip(pitches, intervals, strict=True)
             if np.isfinite(key) and 0 < round(key) <= 127 and a*scale < len(audio)/RATE]
    return Singing(audio, notes)
