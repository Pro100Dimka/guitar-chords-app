"""Extract guitar or subtract vocals locally with the six-source HT-Demucs export."""

from pathlib import Path
import subprocess
import wave


def separate_guitar(
    audio: Path, model: Path, output: Path, ffmpeg: str, *, without_vocals: bool = False
) -> None:
    try:
        import numpy as np
        import onnxruntime as ort
    except ImportError as error:
        raise ValueError("Automatic guitar separation needs numpy and onnxruntime") from error

    if not model.is_file():
        raise ValueError("The six-source HT-Demucs ONNX model was not found")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 6
    engine = ort.InferenceSession(str(model), sess_options=options, providers=["CPUExecutionProvider"])
    inputs, outputs = engine.get_inputs(), engine.get_outputs()
    if (
        len(inputs) != 1 or inputs[0].shape != [1, 2, 343980]
        or len(outputs) != 1 or outputs[0].shape != [1, 6, 2, 343980]
    ):
        raise ValueError("Expected the six-source HT-Demucs waveform ONNX export")

    rate, block = 44100, 343980
    raw = subprocess.run(
        [ffmpeg, "-nostdin", "-v", "error", "-i", str(audio),
         "-t", "901", "-vn", "-ar", str(rate), "-ac", "2", "-f", "f32le", "-"],
        capture_output=True, check=True, timeout=60,
    ).stdout
    stereo = np.frombuffer(raw, dtype="<f4").reshape(-1, 2).T
    if not rate <= stereo.shape[1] <= 900 * rate:
        raise ValueError("Choose audio between 1 second and 15 minutes")
    center = stereo.mean(axis=0)
    scale = max(0.001, float(center.std()))
    raw_stereo = stereo
    stereo = (raw_stereo - center.mean()) / scale
    advance = int(block * 0.77)
    overlap = block - advance
    blend = np.ones(block, dtype=np.float32)
    blend[:overlap] = np.linspace(0.001, 1, overlap)
    blend[-overlap:] = np.linspace(1, 0.001, overlap)
    total = stereo.shape[1]
    channels = 2 if without_vocals else 1
    separated = np.zeros((channels, total), dtype=np.float32)
    weights = np.zeros(total, dtype=np.float32)

    for start in range(0, total, advance):
        stop = min(total, start + block)
        count = stop - start
        chunk = np.pad(stereo[:, start:stop], ((0, 0), (0, block - count)))
        # Output order of the six-source export is drums, bass, other,
        # vocals, guitar, piano.
        stems = engine.run(None, {inputs[0].name: chunk[None]})[0]
        stem = stems[0, 3 if without_vocals else 4, :, :count]
        if not without_vocals:
            stem = stem.mean(axis=0, keepdims=True)
        separated[:, start:stop] += stem * blend[:count]
        weights[start:stop] += blend[:count]

    # Guard against a non-finite export instead of passing a corrupt stem
    # to the chord engine.
    separated = separated / weights * scale
    audio_out = raw_stereo - separated if without_vocals else separated
    if not np.isfinite(audio_out).all():
        raise ValueError("Source separation returned invalid samples")
    waveform = (np.clip(audio_out.T, -1, 0.99996) * 32767).astype("<i2")
    with wave.open(str(output), "wb") as handle:
        handle.setnchannels(channels)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(waveform.tobytes())
