"""Offline calibration only. Each input NPZ (heads, guitars) needs a sibling JAMS.

Pass only training recordings. Keep backing tracks disjoint from evaluation.
Print coefficients without updating the engine.
"""
import argparse
import json
from pathlib import Path
import sys

import numpy as np
from scipy.optimize import linear_sum_assignment, minimize
from scipy.special import expit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "stems"))
from fretboard import attack_context, joint_features, repeat_features, stroke_features, stroke_spectrum


def examples(path, *, context=False, repeat=False, joint=False):
    with np.load(path) as features:
        frames, = features["heads"]
        audio, = features["guitars"]
    rows, pitches, x = stroke_features(frames)
    times = frames[rows, 0]
    x = np.column_stack((x, stroke_spectrum(audio, times, pitches)))
    if context or repeat or joint:
        x = np.column_stack((x, attack_context(audio, times, pitches)))
    if repeat or joint:
        x = np.column_stack((x, repeat_features(audio, times, pitches)))
    if joint:
        x = np.column_stack((x, joint_features(frames, rows, pitches, x)))
    labels = np.zeros(len(rows))
    jams = json.loads(path.with_suffix(".jams").read_text(encoding="utf8"))
    notes = sorted((note["time"], round(note["value"]))
                   for track in jams["annotations"] if track["namespace"] == "note_midi"
                   for note in track["data"])
    if not notes:
        raise ValueError(f"No note_midi labels for {path}")
    for pitch in np.unique(pitches):
        reference = np.array([t for t, m in notes if m == pitch])
        indices = np.flatnonzero(pitches == pitch)
        errors = abs(reference[:, None]-times[indices])
        i, j = linear_sum_assignment(np.where(errors <= .045, errors, 1e5))
        labels[indices[j[errors[i, j] <= .045]]] = 1
    return x, labels


def fit(paths, *, context=False, repeat=False, joint=False):
    features, labels = zip(*(examples(path, context=context, repeat=repeat, joint=joint)
                             for path in paths))
    x = np.concatenate(features)
    y = np.concatenate(labels)
    center, scale = x.mean(axis=0), x.std(axis=0)+1e-5
    design = np.column_stack((np.ones(len(y)), (x-center)/scale))

    def loss(weights):
        logits = design @ weights
        cost = np.logaddexp(0, logits*(1-2*y)).sum()+.5*(weights @ weights)
        return cost, design.T @ (expit(logits)-y)+weights

    result = minimize(loss, np.zeros(design.shape[1]), jac=True, method="L-BFGS-B")
    if not result.success:
        raise RuntimeError(result.message)
    coef = result.x[1:]/scale
    return np.r_[result.x[0]-center @ coef, coef]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("recordings", type=Path, nargs="+")
    parser.add_argument("--context", action="store_true", help="Fit ATTACK_WEIGHTS with phase and flux")
    parser.add_argument("--repeat", action="store_true", help="Fit REPEAT_WEIGHTS with sustain prediction")
    parser.add_argument("--joint", action="store_true", help="Fit JOINT_WEIGHTS with surrounding strings")
    args = parser.parse_args()
    print(np.round(fit(args.recordings, context=args.context, repeat=args.repeat, joint=args.joint), 5).tolist())
