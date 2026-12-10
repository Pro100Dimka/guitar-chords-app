"""Train a tiny independent sustain/onset/offset model on real GuitarSet.

DESKTOP RESEARCH ONLY. Uses Basic Pitch's fixed native note/onset activations,
not audio references at inference. No Python, trainer, or training labels are
included in FreeTune Android/iOS. A validation performer is never trained on;
locked TEST families are never loaded. This is a preliminary development
experiment, NOT proof of full score/GP5/multiguitar recognition accuracy.
"""
import argparse
import csv
import json
import math
import os
from pathlib import Path

# Keep BLAS reproducible and bounded on CI and low-end desktops.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
import numpy as np

SEED = 20261210
HEADS = ("sustain", "onset", "offset")
HIDDEN = 24
OFFSETS = (-3, -2, -1, 0, 1, 2, 3)


def features(source):
    """Local pitch history + harmonic-neighbor evidence (no annotations)."""
    if source.ndim != 3 or source.shape[1:] != (88, 2):
        raise ValueError("Expected native [frames,88,(pitch,onset)] features")
    if not np.isfinite(source).all() or (source < 0).any() or (source > 1.0001).any():
        raise ValueError("Nonfinite or out-of-range native activations")
    frames, pitches, _ = source.shape
    padded = np.pad(source, ((3, 3), (0, 0), (0, 0)), mode="edge")
    parts = [padded[3 + offset:3 + offset + frames] for offset in OFFSETS]
    pitch = source[..., 0]
    onset = source[..., 1]
    # A pitch may appear only as a strong overtone of a lower fundamental.
    # Include BOTH lower and upper octave context; a double octave can also
    # be a genuine independently attacked guitar voice.
    lower_oct = np.zeros_like(pitch)
    upper_oct = np.zeros_like(pitch)
    lower_oct[:, 12:] = pitch[:, :-12]
    upper_oct[:, :-12] = pitch[:, 12:]
    lower_fifth = np.zeros_like(pitch)
    lower_fifth[:, 7:] = pitch[:, :-7]
    adjacent = np.zeros_like(pitch)
    adjacent[:, 1:-1] = np.maximum(pitch[:, :-2], pitch[:, 2:])
    change = padded[5:5 + frames, :, 0] - padded[1:1 + frames, :, 0]
    parts += [
        lower_oct[..., None], upper_oct[..., None],
        lower_fifth[..., None], adjacent[..., None],
        np.maximum(change, 0)[..., None], np.maximum(-change, 0)[..., None],
        (pitch * onset)[..., None]
    ]
    return np.concatenate(parts, axis=-1).astype(np.float32, copy=False)


def load(path):
    with np.load(path, allow_pickle=False) as record:
        required = ("features", "labels", "loss_mask", "frame_seconds")
        if any(key not in record for key in required):
            raise ValueError(f"Missing joined native/label fields in {path}")
        source = record["features"].astype(np.float32)
        target = record["labels"].astype(np.float32)
        mask = record["loss_mask"].astype(np.float32)
        seconds = record["frame_seconds"].astype(np.float64)
    if target.shape != source.shape[:2] + (3,) or mask.shape != target.shape:
        raise ValueError("Pitch/onset/offset tensors have inconsistent shapes")
    if len(seconds) != len(source) or not np.isfinite(seconds).all() or np.any(np.diff(seconds) <= 0):
        raise ValueError("Misaligned source frame seconds")
    if np.any((target < 0) | (target > 1)) or np.any((mask < 0) | (mask > 1)):
        raise ValueError("Invalid supervision labels or masks")
    return source, target, mask, seconds


def corpus(root):
    root = Path(root)
    train = sorted((root / "train").glob("*.npz"))
    validation = sorted((root / "validation").glob("*.npz"))
    if not train or not validation:
        raise ValueError("Need separate TRAIN and validation performer")
    if {x.stem for x in train} & {x.stem for x in validation}:
        raise ValueError("Data leakage across train/validation recordings")
    # Every release name is a GuitarSet id containing the performer.
    train_players = {p.stem.split("_", 1)[0] for p in train}
    val_players = {p.stem.split("_", 1)[0] for p in validation}
    if train_players & val_players or len(val_players) != 1:
        raise ValueError("Train/validation performers overlap")
    if any("_" not in f.stem or f.stem.split("_", 1)[0] not in
           {"00", "01", "02", "03", "04", "05"} for f in train + validation):
        raise ValueError("Unknown/non-GuitarSet corpus id")
    return train, validation


def sample_training(train, rng, max_positive=10000, max_negative=14000):
    rows, labels, masks = [], [], []
    for path in train:
        raw, y, mask, _ = load(path)
        expanded = features(raw)
        x = expanded.reshape(-1, expanded.shape[-1])
        true = y.reshape(-1, 3)
        valid = mask.reshape(-1, 3)
        positives = np.flatnonzero((true * valid).sum(axis=-1) > 0)
        negatives = np.flatnonzero((true * valid).sum(axis=-1) == 0)
        if len(positives) > max_positive:
            positives = rng.choice(positives, max_positive, replace=False)
        maximum = min(max_negative, max(2000, len(positives) * 3))
        negative = rng.choice(negatives, min(len(negatives), maximum), replace=False)
        selected = np.concatenate((positives, negative))
        rows.append(x[selected])
        labels.append(true[selected])
        masks.append(valid[selected])
    x = np.concatenate(rows)
    y = np.concatenate(labels)
    m = np.concatenate(masks)
    if any(float((y[:, i] * m[:, i]).sum()) < 10 for i in range(3)):
        raise ValueError("Insufficient independently labelled onsets/offsets")
    return x, y, m


def sigmoid(z):
    return 1.0 / (1.0 + np.exp(-np.clip(z, -30, 30)))


def infer(x, weights):
    normalized = np.clip((x - weights["mean"]) / weights["std"], -20, 20)
    hidden = np.maximum(0.0, normalized @ weights["w1"] + weights["b1"])
    return sigmoid(hidden @ weights["w2"] + weights["b2"])


def learn(x, labels, mask, epochs, seed=SEED):
    if x.ndim != 2 or labels.shape != (len(x), 3) or mask.shape != labels.shape:
        raise ValueError("Invalid training matrix shape")
    if epochs < 1 or epochs > 60:
        raise ValueError("Bound training epochs to prevent runaways")
    rng = np.random.default_rng(seed)
    mean = x.mean(axis=0)
    std = x.std(axis=0).clip(min=0.05)
    normalized = np.clip((x - mean) / std, -20, 20).astype(np.float32)
    dims = normalized.shape[-1]
    weights = {
        "mean": mean.astype(np.float32), "std": std.astype(np.float32),
        "w1": (rng.standard_normal((dims, HIDDEN)) * math.sqrt(2 / dims)).astype(np.float32),
        "b1": np.zeros(HIDDEN, dtype=np.float32),
        "w2": (rng.standard_normal((HIDDEN, 3)) * .08).astype(np.float32),
        "b2": np.zeros(3, dtype=np.float32),
    }
    # Handle sparse exact-time attack and offset heads without using validation
    # annotations to set training parameters.
    positive = (labels * mask).sum(axis=0)
    negative = ((1-labels) * mask).sum(axis=0)
    pos_weight = np.clip(negative / np.maximum(1, positive), 1, 50)
    adam_m = {name: np.zeros_like(w) for name,w in weights.items() if name not in ("mean","std")}
    adam_v = {name: np.zeros_like(w) for name,w in weights.items() if name not in ("mean","std")}
    count = 0
    for epoch in range(epochs):
        indices = rng.permutation(len(x))
        for start in range(0, len(indices), 2048):
            chosen = indices[start:start+2048]
            p = normalized[chosen]
            y = labels[chosen]
            valid = mask[chosen]
            z = p @ weights["w1"] + weights["b1"]
            h = np.maximum(z, 0)
            probability = sigmoid(h @ weights["w2"] + weights["b2"])
            rebalance = np.where(y > 0.5, pos_weight, 1.0)
            # Normalize each independent head instead of allowing abundant
            # sustain frames to silence the sparse onset/offset gradients.
            scale = np.maximum((valid * rebalance).sum(axis=0), 1)
            error = (probability - y) * rebalance * valid / scale
            grad = {
                "w2": h.T @ error + 0.0001 * weights["w2"],
                "b2": error.sum(axis=0),
            }
            back = (error @ weights["w2"].T) * (z > 0)
            grad["w1"] = p.T @ back + 0.0001 * weights["w1"]
            grad["b1"] = back.sum(axis=0)
            count += 1
            learning_rate = 0.002
            for key in ("w1", "b1", "w2", "b2"):
                g = grad[key].astype(np.float32)
                adam_m[key] = .9 * adam_m[key] + .1 * g
                adam_v[key] = .999 * adam_v[key] + .001 * (g * g)
                m = adam_m[key] / (1 - .9**count)
                v = adam_v[key] / (1 - .999**count)
                weights[key] -= learning_rate * m / (np.sqrt(v) + 1e-8)
    return weights, pos_weight.tolist()


def frame_stats(truth, observed, mask):
    chosen = mask.astype(bool)
    t = truth[chosen] > 0.5
    p = observed[chosen] >= 0.5
    tp = int(np.count_nonzero(t & p))
    fn = int(np.count_nonzero(t & ~p))
    fp = int(np.count_nonzero(~t & p))
    return {"tp": tp, "fn": fn, "fp": fp,
            "precision": tp / max(1, tp + fp),
            "recall": tp / max(1, tp + fn),
            "f1": 2 * tp / max(1, 2*tp + fn + fp)}


def onset_events(scores, seconds, threshold, activity=None):
    """Predict sparse MIDI onset peaks without reference notes or note scores."""
    if scores.shape != (len(seconds), 88):
        raise ValueError("Invalid onset-head dimension")
    events = []
    for pitch in range(88):
        row = scores[:, pitch]
        prior = np.r_[0., row[:-1]]
        after = np.r_[row[1:], 0.]
        candidate = np.flatnonzero((row >= threshold) & (row > prior) & (row >= after))
        if activity is not None:
            candidate = candidate[activity[candidate, pitch] >= 0.25]
        selected = []
        for i in sorted(candidate, key=lambda i: float(row[i]), reverse=True):
            if all(abs(seconds[i] - seconds[j]) >= 0.06 for j in selected):
                selected.append(int(i))
        events.extend((float(seconds[i]), pitch + 21) for i in selected)
    return sorted(events)


def onset_scores(truth, predicted):
    """Exact pitch, one-to-one 50-ms onset windows, same as official scorer."""
    from collections import defaultdict, deque
    groups = defaultdict(deque)
    for t, pitch in sorted(predicted):
        groups[pitch].append(float(t))
    matched = 0
    for t, pitch in sorted(truth):
        row = groups[pitch]
        while row and row[0] < t - .05:
            row.popleft()
        if row and row[0] <= t + .05:
            row.popleft()
            matched += 1
    return {"matched": matched,
            "missed": len(truth)-matched,
            "extra": len(predicted)-matched,
            "f1": 2*matched/max(1, len(truth)+len(predicted))}


def evaluate(model, files):
    totals = {name: {"tp":0, "fp":0, "fn":0} for name in HEADS}
    baseline = {name: {"tp":0, "fp":0, "fn":0} for name in HEADS[:2]}
    event = {"model": {"matched":0,"missed":0,"extra":0},
             "native_head_proxy": {"matched":0,"missed":0,"extra":0}}
    for path in files:
        raw, truth, masks, seconds = load(path)
        expanded = features(raw)
        values = infer(expanded.reshape(-1, expanded.shape[-1]), model).reshape(truth.shape)
        native = np.stack((raw[..., 0] >= .35, raw[..., 1] >= .55), axis=-1)
        for j, name in enumerate(HEADS):
            metric = frame_stats(truth[...,j], values[...,j], masks[...,j])
            for k in ("tp","fp","fn"): totals[name][k] += metric[k]
            if j < 2:
                metric = frame_stats(truth[...,j], native[...,j], masks[...,j])
                for k in ("tp","fp","fn"): baseline[name][k] += metric[k]
        refs = [(float(seconds[i]),p+21)
                for i,p in np.argwhere(truth[...,1] > 0.5)]
        for name, probabilities, active, cut in (
                ("model",values[...,1],values[...,0],.50),
                ("native_head_proxy",raw[...,1],raw[...,0],.55)):
            pred = onset_events(probabilities, seconds, cut, activity=active)
            scored = onset_scores(refs,pred)
            for k in ("matched","missed","extra"):event[name][k] += scored[k]
    def finalize(count):
        tp, fp, fn = (count[k] for k in ("tp","fp","fn"))
        return {**count, "f1": 2*tp / max(1,2*tp+fp+fn),
                "precision": tp/max(1,tp+fp), "recall": tp/max(1,tp+fn)}
    for stage in event.values():
        stage["f1"] = 2*stage["matched"]/max(1,2*stage["matched"]+stage["missed"]+stage["extra"])
    return {"frames":{k:finalize(v) for k,v in totals.items()},
            "native_head_proxy_frames":{k:finalize(v) for k,v in baseline.items()},
            "onsets":event}


def run(root, output, epochs):
    train, val = corpus(root)
    rng = np.random.default_rng(SEED)
    x, y, mask = sample_training(train, rng)
    weights, rebalancing = learn(x, y, mask, epochs)
    report = evaluate(weights, val)
    report["training"] = {
        "train_takes": len(train), "validation_takes": len(val),
        "train_performers": sorted({x.stem.split("_")[0] for x in train}),
        "validation_performer": val[0].stem.split("_")[0],
        "sample_count": len(x),
        "seed": SEED, "epochs": epochs, "positive_weights": rebalancing
    }
    report["limitations"] = (
       "Research-only frame-head neural correction trained on a development split. "
       "Native event decoder, musical durations, multi-instrument source attribution, "
       "mobile speed, and held-out test scores are NOT measured here. "
       "Offset labels are score annotations, not independently measured damping."
    )
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    serial = {key: tensor.tolist() for key,tensor in weights.items()}
    (output/"experimental-three-head-model.json").write_text(
        json.dumps({"version":1, "heads":HEADS, "input_features":len(weights["mean"]),
                    "hidden":HIDDEN, "weights":serial,
                    "training_seed":SEED, "research_only":True}, separators=(",",":"))
    )
    (output/"validation-metrics.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--corpus", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--epochs", type=int, default=12)
    args = parser.parse_args()
    run(args.corpus, args.output, args.epochs)
