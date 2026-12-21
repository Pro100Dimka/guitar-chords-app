"""Evaluate Direct on extracted GuitarSet microphone files with independent labels."""

import argparse
import json
from pathlib import Path

import numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import maximum_bipartite_matching


def matches(target, played, *, releases=False, roles=False):
    """One-to-one matches. Require equal MIDI pitch and <=50 ms onset error."""
    if not target or not played:
        return 0
    t, e, p, r = np.asarray(target).T[:, :, None]
    a, b, q, s = np.asarray(played).T
    valid = (p == q) & (np.abs(t - a) <= 0.05)
    if releases:
        valid &= np.abs(e - b) <= np.maximum(0.05, 0.2 * (e - t))
    if roles:
        valid &= r == s
    return int(
        np.sum(maximum_bipartite_matching(csr_matrix(valid), perm_type="column") >= 0)
    )


def evaluate(target, out):
    played = [
        (t, e, p, role)
        for role, (setup, notes) in enumerate(out)
        for t, e, p, *_ in notes
    ]
    return np.array(
        [
            len(target),
            len(played),
            matches(target, played),
            matches(target, played, releases=True),
            matches(target, played, roles=True),
            matches(target, played, roles=True, releases=True),
        ]
    )


def lead_errors(target, out):
    """Account for each solo note once. Reserve correct backing matches first.

    A written unison cannot simultaneously count as a correct backing note
    and as a solo note that should be moved to the other staff. Loose time
    and octave matches are diagnostics only, never transcription credit.
    """
    ref = sorted(target)
    played = sorted(
        (t, p, role) for role, (_, notes) in enumerate(out) for t, _, p, *_ in notes
    )
    counts = np.zeros(6, dtype=int)
    if not ref or not played:
        counts[-1] = sum(r == 1 for _, _, _, r in ref)
        return counts
    t, _, p, r = np.asarray(ref).T
    a, q, s = np.asarray(played).T
    error = np.abs(t[:, None] - a)
    interval = np.abs(p[:, None] - q)
    exact = (error <= 0.05) & (interval == 0)
    available = np.ones(len(played), dtype=bool)
    pending = np.ones(len(ref), dtype=bool)

    def assign(edges):
        pairs = maximum_bipartite_matching(
            csr_matrix(edges & pending[:, None] & available), perm_type="column"
        )
        found = pairs >= 0
        pending[found] = False
        available[pairs[found]] = False
        return int(np.sum(found & (r == 1)))

    counts[0] = assign(exact & (r[:, None] == s))
    pending &= r == 1
    counts[1] = assign(exact & (s == 0))
    shared = pending & exact.any(axis=1)
    counts[2] = shared.sum()
    pending[shared] = False
    counts[3] = assign((error <= 0.12) & (interval == 0))
    counts[4] = assign((error <= 0.05) & (interval == 12))
    counts[5] = pending.sum()
    return counts


def lead_continuity(target, out):
    """Count adjacent reference attacks retained in full on the lead staff.

    Treat strings within 50 ms of the first as one attack, never combine
    across a gap greater than one second. The matching is one-to-one.
    """
    ref = sorted(n for n in target if n[3] == 1)
    if not ref:
        return np.zeros(4, dtype=int)
    notes = [(t, e, p, r) for r, (_, part) in enumerate(out) for t, e, p, *_ in part]
    found = matches(ref, notes)
    lead = [n for n in notes if n[-1] == 1]
    paired = np.zeros(len(ref), dtype=bool)
    if lead:
        t, _, p, _ = np.asarray(ref).T
        a, _, q, _ = np.asarray(lead).T
        edges = (p[:, None] == q) & (np.abs(t[:, None] - a) <= 0.05)
        paired = maximum_bipartite_matching(csr_matrix(edges), perm_type="column") >= 0
    starts = []
    intact = []
    for (t, *_), hit in zip(ref, paired, strict=True):
        if not starts or t - starts[-1] > 0.05:
            starts.append(t)
            intact.append(hit)
        else:
            intact[-1] &= hit
    adjacent = np.diff(starts) <= 1
    return np.array(
        [
            len(ref),
            found,
            adjacent.sum(),
            (
                adjacent
                & np.array(intact[1:], dtype=bool)
                & np.array(intact[:-1], dtype=bool)
            ).sum(),
        ]
    )


def by_role(target, out):
    """Report missing voices even if the global pitch score looks good."""
    result = []
    for role in (0, 1):
        truth = [n for n in target if n[3] == role]
        notes = out[role][1] if role < len(out) else []
        played = [(t, end, p, role) for t, end, p, *_ in notes]
        result.append(
            [
                len(truth),
                len(played),
                matches(truth, played),
                matches(truth, played, releases=True),
            ]
        )
    return np.array(result)


def labels(folder, keys):
    return [
        (d["time"], d["time"] + d["duration"], round(d["value"]), role)
        for role, key in enumerate(keys)
        for a in json.loads((folder / (key + ".jams")).read_text(encoding="utf8"))[
            "annotations"
        ]
        if a["namespace"] == "note_midi"
        for d in a["data"]
    ]


def read_score(path, first):
    """Play the exported tempo map and rejoin tied notes before scoring."""
    from xml.etree import ElementTree as ET

    from score_cleanup import unpack

    parts = ET.parse(path).findall("part")
    boundaries = [first]
    tempo = width = None
    for measure in parts[0].findall("measure"):
        sound = measure.find("direction/sound[@tempo]")
        if sound is not None:
            tempo = float(sound.get("tempo"))
        if not tempo:
            raise ValueError("Missing initial tempo")
        meter = measure.find("attributes/time")
        if meter is not None:
            width = 4 * int(meter.findtext("beats")) / int(meter.findtext("beat-type"))
        if not width:
            raise ValueError("Missing meter")
        boundaries.append(boundaries[-1] + width * 60 / tempo)
    result = []
    for part in parts:
        events, _, bars = unpack(part)
        if not events:
            result.append(({}, []))
            continue
        grid = [bar["tick"] for bar in bars] + [bars[-1]["tick"] + bars[-1]["ticks"]]
        ticks = [[e["tick"], e["tick"] + e["ticks"]] for e in events]
        times = np.interp(ticks, grid, boundaries)
        result.append(
            (
                {},
                [
                    (t, end, event["midi"])
                    for (t, end), event in zip(times, events, strict=True)
                ],
            )
        )
    return result


def reflections(stereo, rate):
    """Simulate two early reflections for evaluation only."""
    reflected = stereo.copy()
    for delay, gain in [(0.012, 0.22), (0.023, 0.13)]:
        k = round(rate * delay)
        reflected[k:] += gain * stereo[:-k, ::-1]
    return reflected


def benchmark(
    folder, layout, *, room=False, score=False, single=False, lead_mask=False
):
    from tempfile import TemporaryDirectory

    import soundfile as sf
    from direct_guitar import arrange, export_score, load_model, observe, torch
    from evaluate_duets import LAYOUTS
    from scipy.signal import resample_poly
    from tonal_context import context

    torch.set_num_threads(2)
    model = load_model()
    if lead_mask:
        from lead_mask import load_separator, separate_roles

        separator = load_separator()
    recordings = {}
    files = {}
    for file in sorted(folder.glob("*.wav" if single else "*_mic.wav")):
        if single and not file.name.endswith("_mic.wav"):
            if not file.with_suffix(".jams").exists():
                raise ValueError(f"Missing annotation for {file.name}")
            recordings[file] = {"comp": file.stem}
            files[file.stem] = file
            continue
        key = file.name.removesuffix("_mic.wav")
        files[key] = file
        _, backing, role = key.split("_")
        group = recordings.setdefault(backing, {})
        if role in group:
            raise ValueError("Expected one pair per backing")
        group[role] = key
    if not recordings:
        raise ValueError("No microphone recordings")
    results = []
    voices = []
    continuity = []
    errors = []
    for group in recordings.values():
        if single and "comp" not in group:
            continue
        keys = [group["comp"]] if single else [group["comp"], group["solo"]]
        waves = []
        for key in keys:
            x, sr = sf.read(files[key], dtype="float32")
            if single:
                if x.ndim == 2:
                    x = x.mean(1)
                if sr != 44100:
                    x = resample_poly(x, 44100, sr)
                    sr = 44100
            if sr != 44100 or x.ndim != 1 or not x.std():
                raise ValueError(key)
            waves.append(x * (0.08 / x.std()))
        n = max(map(len, waves))
        mix = (
            np.ones((2, 1), dtype="f")
            if single
            else np.asarray(LAYOUTS[layout], dtype="f")
        )
        stereo = (mix @ np.array([np.pad(x, (0, n - len(x))) for x in waves])).T
        if room:
            stereo = reflections(stereo, sr)
        obs = observe(stereo, model)
        if lead_mask and "sources" not in obs:
            obs["role_wave"] = separate_roles(stereo, *separator)
        ctx = context(obs["stereo"])
        if score and ctx is not None:
            with TemporaryDirectory() as tmp:
                dest = Path(tmp) / "score"
                played = export_score(obs, ctx, dest, "Evaluation")
                first = min(n[0] for _, notes in played for n in notes)
                out = read_score(dest / "GP6.xml", first)
        else:
            out = arrange(obs, ctx) if ctx is not None else []
        target = labels(folder, keys)
        values = evaluate(target, out)
        voices.append(by_role(target, out))
        if not single:
            continuity.append(lead_continuity(target, out))
            errors.append(lead_errors(target, out))
        mode = (
            "masked" if obs.get("masked") else "pair" if "sources" in obs else "shared"
        )
        print(keys, mode, values, "by role", voices[-1].tolist(), flush=True)
        results.append(values)
    if not results:
        raise ValueError("No recordings for this layout")
    if continuity:
        print(
            "Lead: correct, backing only, shared detection, timing, octave, unresolved",
            np.sum(errors, axis=0),
        )
        print(
            "Lead notes, found on either staff, adjacent attacks, intact adjacent attacks",
            np.sum(continuity, axis=0),
        )
    total = np.sum(results, axis=0)
    print("reference predicted pitch+onset +release +role +both", total)
    print("F1 (%)", np.round(200 * total[2:] / sum(total[:2]), 2))
    for name, counts in zip(
        ("accompaniment", "lead"), np.sum(voices, axis=0), strict=True
    ):
        if sum(counts[:2]):
            print(
                name,
                "reference predicted pitch+onset +release",
                counts,
                "F1 (%)",
                np.round(200 * counts[2:] / sum(counts[:2]), 2),
            )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    parser.add_argument("--layout", choices=["mono", "wide", "reverse"], default="wide")
    parser.add_argument(
        "--room", action="store_true", help="Add early stereo reflections"
    )
    parser.add_argument(
        "--score", action="store_true", help="Evaluate after score quantization"
    )
    parser.add_argument(
        "--lead-mask", action="store_true", help="Use the experimental lead separator"
    )
    parser.add_argument(
        "--single",
        action="store_true",
        help="Use just the accompanist in dual mono to measure false splits",
    )
    args = parser.parse_args()
    benchmark(
        args.folder,
        args.layout,
        room=args.room,
        score=args.score,
        single=args.single,
        lead_mask=args.lead_mask,
    )
