"""Offline research training of distinct pitch/sustain, onset and offset heads.

This is a SMALL supervised temporal correction model over already inferred
Basic Pitch activity/onset activations, not a model processing waveforms and not
an independent neural instrument separator. It does NOT run in the mobile app.
GuitarSet annotation releases are score gates, not measured physical mutes.

Train only on a sealed train split. Choose one checkpoint using another PLAYER.
The test split, names of compositions, target tempo and tabs never enter model
inputs. All reported scores are FRAME-LEVEL, not 50 ms note-event F1, until a
separate full-audio inference/decoding benchmark is performed.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import random
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

PITCHES = 88
CHANNELS = 3
OUTPUTS = ("sustain", "onset", "offset")


class TemporalNoteHeads(nn.Module):
    """Three separately supervised heads sharing a small temporal/pitch encoder."""

    def __init__(self, width: int = 24):
        super().__init__()
        self.encoder = nn.Sequential(
            nn.Conv2d(2, width, (5, 3), padding=(2, 1)),
            nn.GELU(),
            nn.Conv2d(width, width, (5, 3), dilation=(2, 1), padding=(4, 1)),
            nn.GELU(),
            nn.Conv2d(width, width, (5, 3), dilation=(4, 1), padding=(8, 1)),
            nn.GELU(),
        )
        self.heads = nn.ModuleList([nn.Conv2d(width, 1, 1) for _ in OUTPUTS])

    def forward(self, features):
        hidden = self.encoder(features)
        return torch.cat([head(hidden) for head in self.heads], dim=1)


def records(corpus: Path):
    with (corpus / "corpus-manifest.csv").open(encoding="utf-8-sig", newline="") as fh:
        entries = list(csv.DictReader(fh))
    if not entries or len(entries) != len({row["id"] for row in entries}):
        raise ValueError("Empty or duplicate corpus IDs")
    train, validation = [], []
    for row in entries:
        identifier, split = row["id"], row["split"]
        if not identifier or "/" in identifier or "\\" in identifier or ".." in identifier:
            raise ValueError("Invalid training example ID")
        if split not in ("train", "validation"):
            raise ValueError("Locked test examples cannot be used for training")
        path = corpus / split / (identifier + ".npz")
        if not path.is_file():
            raise FileNotFoundError(path)
        (train if split == "train" else validation).append((identifier, path))
    if not train or not validation:
        raise ValueError("Both training and independent validation are mandatory")
    tr_players = {k.split("_", 1)[0] for k, _ in train}
    va_players = {k.split("_", 1)[0] for k, _ in validation}
    if tr_players & va_players:
        raise ValueError("One performer appears in both training and validation")
    return sorted(train), sorted(validation)


def read_example(path: Path):
    with np.load(path, allow_pickle=False) as src:
        x = src["features"].astype(np.float32)
        y = src["labels"].astype(np.float32)
        m = src["loss_mask"].astype(np.float32)
        times = src["frame_seconds"].astype(np.float64)
    n = x.shape[0]
    if (x.shape != (n, PITCHES, 2) or y.shape != (n, PITCHES, CHANNELS)
            or m.shape != y.shape or times.shape != (n,) or n == 0
            or not np.isfinite(x).all() or not np.isfinite(y).all()
            or not np.isfinite(m).all() or not np.isfinite(times).all()
            or np.any(np.diff(times) <= 0)
            or np.any((x < 0) | (x > 1)) or np.any((y != 0) & (y != 1))
            or np.any((m != 0) & (m != 1))):
        raise ValueError(f"Corrupt native-frame data: {path}")
    return x, y, m


def make_window(x, y, mask, start, window, context):
    """Keep real future/past context, but train ONLY on center labels."""
    length = min(window, len(x) - start)
    if length <= 0:
        raise ValueError("No data in window")
    left, right = max(0, start - context), min(len(x), start + window + context)
    destination = context - (start - left)
    width = window + 2 * context
    features = np.zeros((width, PITCHES, 2), np.float32)
    labels = np.zeros((width, PITCHES, CHANNELS), np.float32)
    valid = np.zeros_like(labels)
    features[destination:destination + right - left] = x[left:right]
    labels[context:context + length] = y[start:start + length]
    valid[context:context + length] = mask[start:start + length]
    return (torch.from_numpy(features.transpose(2, 0, 1).copy()),
            torch.from_numpy(labels.transpose(2, 0, 1).copy()),
            torch.from_numpy(valid.transpose(2, 0, 1).copy()))


def training_weights(takes, positive_cap=50.0):
    if not (1.0 <= positive_cap <= 100.0):
        raise ValueError("Invalid positive-event loss weight cap")
    # Calculate class balance from TRAIN data only. Bound rare-onset weights.
    positives = np.zeros(CHANNELS, dtype=np.float64)
    totals = np.zeros(CHANNELS, dtype=np.float64)
    for _, path in takes:
        _, y, mask = read_example(path)
        positives += (y * mask).sum((0, 1), dtype=np.float64)
        totals += mask.sum((0, 1), dtype=np.float64)
    if np.any(positives <= 0):
        raise ValueError("Missing positive TRAIN labels for one acoustic head")
    return np.clip((totals - positives) / positives, 1.0, positive_cap).astype(np.float32)


def per_head_loss(logits, truth, mask, weights):
    losses = F.binary_cross_entropy_with_logits(
        logits, truth, pos_weight=weights.view(1, CHANNELS, 1, 1),
        reduction="none",
    )
    denominators = mask.sum(dim=(0, 2, 3)).clamp_min(1)
    return ((losses * mask).sum(dim=(0, 2, 3)) / denominators).mean()


def infer_example(model, x, window, context, device):
    # Fixed overlapping receptive-field context, one center prediction/frame.
    predictions = np.empty((len(x), PITCHES, CHANNELS), dtype=np.float32)
    blank = np.zeros((len(x), PITCHES, CHANNELS), np.float32)
    with torch.inference_mode():
        for start in range(0, len(x), window):
            data, _, _ = make_window(x, blank, blank, start, window, context)
            logits = model(data.unsqueeze(0).to(device))
            probs = logits.sigmoid()[0, :, context:context + window]
            chunk = min(window, len(x) - start)
            predictions[start:start + chunk] = probs[:, :chunk].permute(1, 2, 0).cpu().numpy()
    return predictions


def evaluate(model, takes, window, context, device):
    # This is frame accuracy only. Do not label it note onset/offset event F1.
    tp, fp, fn = (np.zeros(CHANNELS, dtype=np.int64) for _ in range(3))
    model.eval()
    for _, path in takes:
        x, y, mask = read_example(path)
        predicted = infer_example(model, x, window, context, device) >= 0.5
        actual = y > 0.5
        valid = mask > 0.5
        tp += (predicted & actual & valid).sum((0, 1))
        fp += (predicted & ~actual & valid).sum((0, 1))
        fn += (~predicted & actual & valid).sum((0, 1))
    result = {}
    for k, name in enumerate(OUTPUTS):
        result[name] = {
            "tp": int(tp[k]), "fp": int(fp[k]), "fn": int(fn[k]),
            "precision": float(tp[k] / max(1, tp[k] + fp[k])),
            "recall": float(tp[k] / max(1, tp[k] + fn[k])),
            "frame_f1": float(2 * tp[k] / max(1, 2 * tp[k] + fp[k] + fn[k])),
        }
    result["macro_frame_f1"] = float(np.mean([result[name]["frame_f1"] for name in OUTPUTS]))
    return result



def native_head_baseline(takes):
    """Same frame-level truth and masks, but unmodified native model heads.

    Pitch activity at 0.35 and model onset at 0.55 are research probes, not
    the full event decoder's true time-window matching or end-to-end tab F1.
    No pretrained, independently supervised native offset channel exists.
    """
    counts = np.zeros((2, 3), dtype=np.int64)
    for _, path in takes:
        raw, truth, mask = read_example(path)
        probes = (raw[..., 0] >= .35, raw[..., 1] >= .55)
        for k in range(2):
            actual = truth[..., k] > .5
            valid = mask[..., k] > .5
            predicted = probes[k]
            counts[k, 0] += int((predicted & actual & valid).sum())
            counts[k, 1] += int((predicted & ~actual & valid).sum())
            counts[k, 2] += int((~predicted & actual & valid).sum())
    result = {}
    for i, name in enumerate(OUTPUTS[:2]):
        tp, fp, fn = map(int, counts[i])
        result[name] = {
            "tp": tp, "fp": fp, "fn": fn,
            "precision": tp / max(1, tp + fp),
            "recall": tp / max(1, tp + fn),
            "frame_f1": 2 * tp / max(1, 2 * tp + fp + fn),
        }
    return result


# Calibration uses the named validation performer only, after the checkpoint
# is selected by the existing, frozen 0.5-threshold metric. It cannot make
# validation results independent and MUST NOT be represented as TEST accuracy.
VALIDATION_THRESHOLDS = (0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.98, 0.995)


def calibrate_validation(model, takes, window, context, device,
                         thresholds=VALIDATION_THRESHOLDS):
    """Fixed-grid per-head threshold sweep, keeping all validation negatives."""
    thresholds = tuple(float(value) for value in thresholds)
    if not thresholds or any(not (0 < t < 1) for t in thresholds):
        raise ValueError("Calibration thresholds must be finite and within (0,1)")
    counts = np.zeros((len(thresholds), CHANNELS, 3), dtype=np.int64)
    model.eval()
    for _, path in takes:
        x, y, mask = read_example(path)
        probabilities = infer_example(model, x, window, context, device)
        actual = y >= .5
        valid = mask >= .5
        for i, threshold in enumerate(thresholds):
            guessed = probabilities >= threshold
            counts[i, :, 0] += (guessed & actual & valid).sum((0, 1))
            counts[i, :, 1] += (guessed & ~actual & valid).sum((0, 1))
            counts[i, :, 2] += (~guessed & actual & valid).sum((0, 1))
    result = {}
    for head, name in enumerate(OUTPUTS):
        rows = []
        for i, threshold in enumerate(thresholds):
            tp, fp, fn = (int(value) for value in counts[i, head])
            rows.append({
                "threshold": threshold, "tp": tp, "fp": fp, "fn": fn,
                "precision": tp / max(1, tp + fp),
                "recall": tp / max(1, tp + fn),
                "frame_f1": 2 * tp / max(1, 2 * tp + fp + fn),
            })
        # Favor a more conservative threshold on an F1 tie, never select
        # separately by song or by an oracle test score.
        chosen = max(rows, key=lambda row: (row["frame_f1"], row["threshold"]))
        result[name] = {"selected_on_validation": chosen, "sweep": rows}
    return result


def train(corpus, output, *, epochs=8, width=24, window=256,
          context=24, batch_size=4, max_windows_per_take=32, seed=37,
          learning_rate=0.0008, device="cpu", positive_weight_cap=50.0):
    if (epochs < 1 or width < 4 or window < 32 or context < 16
            or batch_size < 1 or max_windows_per_take < 1):
        raise ValueError("Invalid training configuration")
    train_takes, valid_takes = records(Path(corpus))
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    rng = random.Random(seed)
    where = torch.device(device)
    model = TemporalNoteHeads(width).to(where)
    weights = torch.tensor(training_weights(train_takes, positive_weight_cap), device=where)
    optimizer = torch.optim.AdamW(model.parameters(), lr=learning_rate)
    best, best_epoch, report = -1.0, None, []
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    for epoch in range(1, epochs + 1):
        model.train()
        order = list(train_takes)
        rng.shuffle(order)
        losses = []
        for _, path in order:
            x, y, mask = read_example(path)
            starts = list(range(0, len(x), window))
            rng.shuffle(starts)
            starts = starts[:max_windows_per_take]
            for offset in range(0, len(starts), batch_size):
                selected = [make_window(x, y, mask, start, window, context)
                            for start in starts[offset:offset + batch_size]]
                features, labels, valid = (torch.stack(items).to(where)
                                           for items in zip(*selected))
                optimizer.zero_grad(set_to_none=True)
                loss = per_head_loss(model(features), labels, valid, weights)
                if not torch.isfinite(loss):
                    raise ValueError("Nonfinite objective")
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
                optimizer.step()
                losses.append(float(loss.detach().cpu()))
        stats = evaluate(model, valid_takes, window, context, where)
        stats["epoch"] = epoch
        stats["train_loss"] = float(np.mean(losses))
        report.append(stats)
        if stats["macro_frame_f1"] > best:
            best, best_epoch = stats["macro_frame_f1"], epoch
            torch.save({
                "model": model.state_dict(), "width": width,
                "heads": OUTPUTS, "epoch": epoch,
                "seed": seed, "window": window, "context": context,
                "train_players": sorted({k.split("_")[0] for k, _ in train_takes}),
                "validation_players": sorted({k.split("_")[0] for k, _ in valid_takes}),
                "train_manifest_sha256": hashlib.sha256(
                    (Path(corpus) / "corpus-manifest.csv").read_bytes()
                ).hexdigest(),
                "validation_frame_metrics": stats,
            }, output)
        print(json.dumps(stats, sort_keys=True), flush=True)
    # Reopen the actual chosen epoch: the last epoch may be worse.
    checkpoint = torch.load(output, map_location=where, weights_only=True)
    model.load_state_dict(checkpoint["model"])
    calibration = calibrate_validation(model, valid_takes, window, context, where)
    native_baseline = native_head_baseline(valid_takes)
    # A useful frame-level signal is only a necessary first gate. It is not
    # sufficient to justify mobile deployment without full event/score tests.
    development_gate = all(
        calibration[name]["selected_on_validation"]["frame_f1"]
        > native_baseline[name]["frame_f1"]
        for name in OUTPUTS[:2]
    ) and calibration["offset"]["selected_on_validation"]["frame_f1"] >= 0.10
    checkpoint["validation_calibration"] = {
        name: calibration[name]["selected_on_validation"]["threshold"]
        for name in OUTPUTS
    }
    torch.save(checkpoint, output)
    summary = {
        "best_epoch": best_epoch, "best_validation_macro_frame_f1": best,
        "validation_threshold_sweep": calibration,
        "native_head_baseline_frame": native_baseline,
        "development_frame_signal_gate_passed": bool(development_gate),
        "mobile_integration_approved": False,
        "threshold_selection_warning": (
            "Thresholds tuned on already-inspected DEVELOPMENT validation player. "
            "Optimistic and not proof of new event-level or held-out test performance."
        ),
        "train_takes": len(train_takes), "validation_takes": len(valid_takes),
        "model_parameters": sum(p.numel() for p in model.parameters()),
        "class_positive_weights_from_train_only": weights.cpu().tolist(),
        "positive_weight_cap": positive_weight_cap,
        "validation_history": report,
        "limits": "Frame-only GuitarSet development validation. No event F1, "
                  "independent holdout, source separation, full-song GP5 or mobile performance claim.",
    }
    output.with_suffix(".metrics.json").write_text(
        json.dumps(summary, indent=2), encoding="utf-8"
    )
    return summary


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--corpus", type=Path, required=True)
    ap.add_argument("--output", type=Path, required=True)
    ap.add_argument("--epochs", type=int, default=8)
    ap.add_argument("--width", type=int, default=24)
    ap.add_argument("--window", type=int, default=256)
    ap.add_argument("--context", type=int, default=24)
    ap.add_argument("--batch-size", type=int, default=4)
    ap.add_argument("--max-windows-per-take", type=int, default=32)
    ap.add_argument("--seed", type=int, default=37)
    ap.add_argument("--learning-rate", type=float, default=0.0008)
    ap.add_argument("--positive-weight-cap", type=float, default=50.0)
    ap.add_argument("--device", default="cpu")
    args = ap.parse_args()
    train(args.corpus, args.output, epochs=args.epochs, width=args.width,
          window=args.window, context=args.context,
          batch_size=args.batch_size,
          max_windows_per_take=args.max_windows_per_take, seed=args.seed,
          learning_rate=args.learning_rate, device=args.device,
          positive_weight_cap=args.positive_weight_cap)


if __name__ == "__main__":
    main()
