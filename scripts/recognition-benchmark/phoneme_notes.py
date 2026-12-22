"""FreeTune adapter for the vendored ICASSP 2023 phoneme transcription pipeline."""
from dataclasses import dataclass
import hashlib

import numpy as np
from vocal_score import RATE, rhythmic_bounds


@dataclass
class Singing:
    audio: np.ndarray
    notes: list

    def events(self, grid):
        times = [t for bar in grid["bars"] for t in bar["beats"][:-1]]
        times.append(grid["bars"][-1]["beats"][-1])
        ticks = np.arange(len(times))*grid["pulseTicks"]
        pairs = rhythmic_bounds([(a, b) for a, b, _ in self.notes], times, ticks)
        events = []
        for (a, b, key), (start, end) in zip(self.notes, pairs, strict=True):
            if end <= start or b <= a:
                continue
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
