"""Run one unmodified desktop singing transcriber, outside the default Direct path.

CFT17 takes a lead vocal stem. SheetSage2 takes the complete song. Each call
runs in its own process because upstream modules use top-level imports.
"""
import argparse
import json
import os
from pathlib import Path
import sys
import tempfile


MODELS = Path(__file__).resolve().parents[2] / ".local-models"


def cft17(stem, work):
    root = MODELS / "cft17"
    sys.path[:0] = [str(root), str(MODELS / "cft-deps")]
    os.environ["MPLCONFIGDIR"] = str(MODELS / "cft-mpl")
    import librosa
    import torch
    import yaml
    import precompute_cqt_sheetsage as prep
    import predict_to_json_offset as ast

    cfg = yaml.safe_load((root / "config.yaml").read_text(encoding="utf8"))
    device = torch.device("cpu")
    net = ast.CFT(cfg).to(device)
    checkpoint = torch.load(root / "best_model_epoch0174_COn0.8277.pt",
                            map_location=device, weights_only=True)
    net.load_state_dict(checkpoint["model_state_dict"])
    net.eval()
    audio = cfg["audio"]
    rate = cfg["data"]["sample_rate"]
    with tempfile.TemporaryDirectory(dir=work) as folder:
        # The author's CQT batch utility requires a key in its annotation
        # index. No labels are supplied, and plotting is disabled.
        prep.init_worker({"voice": []}, {"voice": stem}, Path(folder), None,
                         False, False, rate, audio["hop_length"], audio["cqt_bins"],
                         audio["bins_per_octave"], librosa.note_to_hz("G1"))
        _, status, error = prep.process_one("voice")
        if status != "ok":
            raise ValueError(error)
        scores = ast.predict_from_npy(net, str(Path(folder) / "voice.npy"), cfg, device)
    # Published v17 epoch 174 operating point, identical for all files.
    return ast.frames_to_notes_offset(*scores, audio["hop_length"], rate,
                                     onset_thresh=.80, frame_thresh=.55, offset_thresh=.20)


def load_mix(song):
    """Read a full mix or recombine all aligned WAV stems in a folder."""
    import soundfile as sf

    paths = sorted(song.glob("*.wav")) if song.is_dir() else [song]
    if not paths:
        raise ValueError(f"No WAV stems in {song}")
    mix = None
    for path in paths:
        audio, rate = sf.read(path, dtype="float32", always_2d=True)
        if mix is None:
            sr = rate
            mix = audio.mean(axis=1)
        else:
            if rate != sr or len(audio) != len(mix):
                raise ValueError(f"Stem length or sample rate mismatch: {path}")
            mix += audio.mean(axis=1)
    return mix, sr


def sheetsage2(song):
    sys.path[:0] = [str(MODELS / "sage-extra"), str(MODELS / "sage-deps"), str(MODELS)]
    os.environ["HF_HOME"] = str(MODELS / "sage-hf")
    os.environ["HF_MODULES_CACHE"] = str(MODELS / "sage-hf/modules")
    os.environ["HF_HUB_OFFLINE"] = "1"
    from SheetSage2.modeling_sheetsage2 import SheetSage2Model

    model = SheetSage2Model.from_pretrained(
        str(MODELS / "SheetSage2"), base_model_path=str(MODELS / "MERT-v2-FullSong"),
        local_files_only=True).eval()
    mix, sr = load_mix(song)
    result = model.transcribe(mix, sampling_rate=sr, preset="paper",
                              prompts=["timestamp", "downbeat_meter", "melody_vocal"])
    return [[float(a), float(b), int(p)] for a, b, p in
            (row.split() for row in result["labs"]["melody_vocal"].splitlines() if row.strip())]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("engine", choices=("cft17", "sheetsage2"))
    parser.add_argument("audio", type=Path)
    parser.add_argument("output", type=Path, help="JSON note intervals in seconds and MIDI pitch")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("Output already exists")
    os.environ["CUDA_VISIBLE_DEVICES"] = "-1"
    import torch

    torch.set_num_threads(2)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    notes = (cft17(args.audio, args.output.parent) if args.engine == "cft17"
             else sheetsage2(args.audio))
    with args.output.open("x", encoding="utf8") as stream:
        json.dump(notes, stream, allow_nan=False)


if __name__ == "__main__":
    main()
