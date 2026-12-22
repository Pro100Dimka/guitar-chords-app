"""Direct adapter for Wang and Jang's CTC-CE singing transcription system."""
from functools import lru_cache
import hashlib
import importlib.util
from pathlib import Path

import numpy as np
from scipy.signal import resample_poly

ROOT = Path(__file__).resolve().parents[2] / ".local-models/ctc-ce"
HASHES = {
    "predictor.py": "11d65a3fb1f768d0f535086f8737f8d2ad6ff1cbaacce86cadab4d9d76a962a2",
    "data_utils/get_feature.py": "b262377b2168c6e1231030f8c79e82622fec3ec3ee0d9a417a4c301fa852f302",
    "data_utils/seq_dataset.py": "3cbbc44d4c7e6e3cd2debdd1f6baf2e69486e70c4308bdc6cc3f4f78f24db9e9",
    "net/onset_and_pitch_0901.py": "c48372893c0db23dcf103d618bcb1aa0e36a9b253b1869b3346a10388ea407df",
    "ctc.yaml": "65cfe6a816429f0723bae02806f5c0c46e9251b161f8d61d283a8055a966df76",
    "ctc.pt": "d641e5379449ca1abb869e11d98d830c94e548633af8e817b19944f6c95a3434",
}


def _module(name):
    spec = importlib.util.spec_from_file_location(Path(name).stem, ROOT / name)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@lru_cache(maxsize=1)
def _engine():
    import yaml

    for name, digest in HASHES.items():
        if hashlib.sha256((ROOT / name).read_bytes()).hexdigest() != digest:
            raise ValueError(f"Unexpected CTC-CE file: {name}")
    cfg = yaml.safe_load((ROOT / "ctc.yaml").read_text())
    predictor = _module("predictor.py").NoteLevelAST(
        ROOT / cfg["network_file"], cfg["network_class_name"],
        device="cpu", model_path=ROOT / "ctc.pt")
    dataset = _module("data_utils/seq_dataset.py").SeqDataset
    return predictor, dataset, cfg


def transcribe(voice, mix):
    """Use the original mix and FreeTune's isolated vocal in place of Spleeter."""
    from phoneme_notes import Singing

    if voice.ndim != 1 or voice.shape != mix.shape:
        raise ValueError("Expected aligned mono vocal and mix at 44100 Hz")
    audio = resample_poly(voice, 160, 441) if len(voice) else np.zeros(0)
    if len(voice) < 1024 or not np.any(voice):
        return Singing(audio, [])
    predictor, dataset, cfg = _engine()
    data = dataset()
    data.init_feature_extractor(ROOT / cfg["feature_extractor_file"], cfg["feature_extractor_class_name"])
    gain = np.max(np.abs(mix)) + 0.0001
    frames = data.feature_extractor.get_all_feature_from_array(voice / gain, mix / gain)
    data.song_id = "direct"
    data.data_instances = list(frames.permute(1, 0, 2).split(20000, dim=1))
    results, _ = predictor.predict(
        data, results_dict={}, show_tqdm=cfg["show_tqdm"],
        onset_thres=cfg["onset_thres"], offset_thres=cfg["offset_thres"])
    return Singing(audio, [tuple(note) for note in results[data.song_id]])
