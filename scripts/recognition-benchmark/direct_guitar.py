"""Direct polyphonic guitar transcription. No forced chord expansion."""

import csv
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from note_comparison import (
    CACHE,
    activations,
    load_riley,
    mono,
    prepare_gtp,
    torch,
)
from note_comparison import (
    releases as frame_releases,
)
from playable_preview import (
    Attack,
    plan,
    stable_octaves,
    steady_positions,
    sustain,
    verify,
)
from scipy.ndimage import maximum_filter1d, uniform_filter1d
from scipy.signal import resample_poly


def load_model():
    with TemporaryDirectory() as tmp:
        prepare_gtp(Path(tmp))
        return load_riley(CACHE / "guitar-fl.pth").eval()


class MixedBlock(torch.nn.Module):
    """Keep the STFT, log mel floor and final regression in float32."""

    def __init__(self, block):
        super().__init__()
        self.block = block
        self.mixed = True

    def forward(self, *args):
        if self.mixed:
            with torch.autocast("cuda", dtype=torch.float16):
                return self.block(*args).float()
        return self.block(*args)


def infer(model, x, device):
    result = activations(model, x, device, batch_size=16 if device == "cuda" else 3)
    if any(not np.isfinite(v).all() for v in result.values()):
        for block in model.children():
            if isinstance(block, MixedBlock):
                block.mixed = False
        result = activations(model, x, device)
        if any(not np.isfinite(v).all() for v in result.values()):
            raise ValueError("Некорректные значения на выходе модели")
    return result


def stereo_votes(stereo, model, device, sources, *, mid=None):
    """Cross-check missed pitches from L/R and sum/difference, before routing."""
    left, right = stereo.T
    side = (left - right) * .5
    scale = max(left.std(), right.std(), 1e-8)
    if side.std() < .02 * scale:
        return 0
    views = []
    for wave in (left, right, (left + right) * .5, side):
        rms = wave.std()
        if rms < .02 * scale:
            views.append(None)
        elif len(views) == 2 and mid is not None and rms >= .5 * scale:
            views.append(mid)
        else:
            pred = infer(model, wave * min(.98 / abs(wave).max(), .1 / rms), device)
            views.append({"frame": pred["frame_output"], "onset": pred["reg_onset_output"],
                          "offset": pred["reg_offset_output"]})
    return merge_votes(sources, views)


def merge_votes(sources, views):
    """Each candidate needs a channel and a sum/difference vote for the same note."""
    votes = {}
    for index, view in enumerate(views):
        if view is not None:
            for k, p, strength in attacks(view):
                votes.setdefault(p, []).append((k, index, strength))
    occupied = set()
    for source in sources:
        for k, p, _ in attacks(source):
            occupied.update((j, p) for j in range(k - 7, k + 8))
    added = 0
    for p, hits in votes.items():
        hits.sort()
        col = p - 21
        for i, (k, index, strength) in enumerate(hits):
            if (k, p) in occupied or strength < .4 or k < 6:
                continue
            peers = hits[max(0, i-3):i+4]
            if not any(abs(u-k) <= 3 and j//2 != index//2 and v >= .35
                       for u, j, v in peers):
                continue
            post = [s["frame"][k:k+8, col].mean() for s in sources]
            role = int(np.argmax(post))
            if len(post) > 1 and max(post) < min(post) + .12:
                continue
            target = sources[role]
            frame = target["frame"][:, col]
            if post[role] < .18 or frame[k-6:k-1].mean() > .4:
                continue
            if not target["attack_evidence"][2*k]:
                continue
            view = views[index]
            if view["frame"][k:k+8, col].mean() < .6:
                continue
            # Keep one measured onset. Extend only while this view still
            # supports the pitch, without copying its later re-attacks.
            tail = view["frame"][k:k+100, col]
            quiet = np.flatnonzero(tail < .3)
            end = k + (int(quiet[0]) if len(quiet) else len(tail))
            if end - k < 6:
                continue
            frame[k:end] = np.maximum(frame[k:end], tail[:end-k])
            target["onset"][k, col] = max(target["onset"][k, col], view["onset"][k, col])
            occupied.update((j, p) for j in range(k-7, k+8))
            added += 1
    return added


def observe(raw, model=None, *, on_shared=None):
    from spatial_lead import foreground, stereo_sources

    device = "cuda" if torch.cuda.is_available() else "cpu"
    stereo = resample_poly(raw, 160, 441, axis=0)
    details = {}
    pair = stereo_sources(stereo, details=details)
    if pair is None and on_shared is not None:
        on_shared(stereo)
    x = mono(stereo)
    x = x * min(0.98 / max(abs(x).max(), 1e-8), 0.1 / max(x.std(), 1e-8))
    with ThreadPoolExecutor(1) as pool:
        if pair is None:
            center_task = pool.submit(foreground, stereo)
            evidence_task = pool.submit(attack_evidence, stereo)
        else:
            channels = [np.column_stack([w, w]) for w in pair]
            evidence = [pool.submit(attack_evidence, ch) for ch in channels]
        if model is None:
            model = load_model()
        model = model.to(device)
        if device == "cuda":
            for name, part in list(model.named_children()):
                if name.endswith("_model") and not isinstance(part, MixedBlock):
                    torch.nn.utils.convert_conv2d_weight_memory_format(
                        part, torch.channels_last
                    )
                    setattr(model, name, MixedBlock(part))
        if pair is not None:
            sources = []
            for wave, ch, task in zip(pair, channels, evidence, strict=True):
                wave = wave * min(0.98 / abs(wave).max(), 0.1 / wave.std())
                pred = infer(model, wave, device)
                sources.append(
                    {
                        "waveform": wave,
                        "stereo": ch,
                        "attack_evidence": task.result(),
                        "frame": pred["frame_output"],
                        "onset": pred["reg_onset_output"],
                        "offset": pred["reg_offset_output"],
                    }
                )
            if os.environ.get("FREETUNE_FOUR_VIEWS") == "1":
                stereo_votes(stereo, model, device, sources)
            return {
                "waveform": x,
                "stereo": stereo,
                "sources": sources,
                "masked": details.get("masked", False),
                **{
                    key: np.maximum(sources[0][key], sources[1][key])
                    for key in ("frame", "onset", "offset")
                },
            }
        pred = infer(model, x, device)
        center = center_task.result()
        aux = None
        if center is not None and center.std() > 1e-8:
            center *= min(0.98 / abs(center).max(), 0.1 / center.std())
            aux = infer(model, center, device)
    obs = {
        "waveform": x,
        "attack_evidence": evidence_task.result(),
        "stereo": stereo,
        "frame": pred["frame_output"],
        "onset": pred["reg_onset_output"],
        "offset": pred["reg_offset_output"],
    }
    if os.environ.get("FREETUNE_FOUR_VIEWS") == "1":
        stereo_votes(stereo, model, device, [obs], mid=obs)
    if aux is not None:
        obs["center"] = {
            "frame": aux["frame_output"],
            "onset": aux["reg_onset_output"],
            "offset": aux["reg_offset_output"],
        }
    return obs


def attacks(obs):
    f = obs["frame"]
    a = obs["onset"]
    # A rising pitch posterior can supply an onset missed by the attack head.
    post = uniform_filter1d(f, 6, axis=0, origin=-3)
    before = uniform_filter1d(f, 6, axis=0, origin=2)
    rise = np.maximum(0, post - before)
    evidence = np.maximum(a, 0.58 * rise) * np.sqrt(np.maximum(post, 0))
    i, j = np.where(
        (evidence == maximum_filter1d(evidence, 13, axis=0))
        & (evidence > 0.15)
        & (post > 0.32)
    )
    valid = (j >= 15) & (j <= 67) & (i + 6 < len(f))
    i, j = i[valid], j[valid]
    # Relative to other onsets in the same short phrase.
    reference = maximum_filter1d(evidence.max(1), 101)
    selected = []
    for k, p in zip(i, j, strict=True):
        v = evidence[k, p]
        if v < 0.32 * reference[k] or (rise[k, p] < 0.15 and a[k, p] < 0.34):
            continue
        selected.append((k, int(p + 21), float(v)))
    return selected


STANDARD = (40, 45, 50, 55, 59, 64)


def attack_evidence(audio):
    from guitar_attack_preview import features
    from scipy.ndimage import maximum_filter1d, uniform_filter1d
    from scipy.signal import find_peaks

    if len(audio) < 640:
        return np.zeros(len(audio) // 80 + 1)
    flux, level = features(audio)
    background = uniform_filter1d(flux, 49)
    prominence = flux / (background + np.percentile(flux, 80) * 0.08 + 1e-10)
    peaks = find_peaks(prominence, height=1.65, distance=12, prominence=0.8)[0]
    evidence = np.zeros_like(flux)
    evidence[peaks] = prominence[peaks]
    # Dense compressed playing can have little dynamic headroom.
    # Only lower the threshold on observed peaks with recurring intervals.
    weak = find_peaks(prominence, height=1.28, distance=13, prominence=0.5)[0]
    for j in weak:
        neighbors = weak[
            np.searchsorted(weak, j - 100) : np.searchsorted(weak, j + 101)
        ]
        periodic = any(
            np.any(abs(neighbors - (2 * j - u)) <= 3) for u in neighbors[neighbors < j]
        )
        if periodic and level[j] > 0.7 * np.percentile(
            level[max(0, j - 45) : j + 46], 80
        ):
            evidence[j] = prominence[j]
    # A muted pick can excite only upper partials without broad spectral change.
    a = audio[: len(audio) // 160 * 160].reshape(-1, 160, 2)
    env = np.linalg.norm(np.diff(a, axis=1), axis=(1, 2))
    motion = uniform_filter1d(env, 3)
    z = (motion[3:] - motion[:-3]) / (
        uniform_filter1d(motion, 51)[3:] + np.percentile(env, 80) * 0.1 + 1e-9
    )
    high = (
        find_peaks(z, height=max(0.15, np.percentile(z, 90)), distance=9)[0] + 2
    ) * 2
    evidence[high] = 1
    evidence = maximum_filter1d(evidence, 17)
    return evidence


def phase_attack(stereo, k, pitch):
    """Look for a local break in phase prediction on the string's harmonics."""
    from scipy.fft import rfft

    start = k * 160 - 1792
    if start < 0 or start + 3584 > len(stereo):
        return False
    windows = np.lib.stride_tricks.sliding_window_view(
        stereo[start : start + 3584], 1024, axis=0
    )[::160]
    bins = np.rint(
        440 * 2 ** ((pitch - 69) / 12) * 2048 / 16000 * np.arange(1, 9)
    ).astype(int)
    bins = bins[bins < 1024]
    z = rfft(windows * np.hanning(1024).astype("f"), 2048)[:, :, bins]
    prev = z[1:-1]
    step = prev * z[:-2].conj()
    predicted = prev * step / (abs(step) + 1e-10)
    change = abs(z[2:] - predicted) * (abs(z[2:]) > abs(prev))
    novelty = np.linalg.norm(change, axis=1)
    local = novelty[5:11].sum(1)
    background = np.concatenate([novelty[:5], novelty[11:]]).mean(0)
    peak = novelty[5 + local.argmax()]
    # Tiny periodic FFT leakage on a stable string can also exceed
    # its own near-zero background. Compare to the local partials too.
    floor = 0.01 * np.linalg.norm(z, axis=1).max()
    return bool(
        peak.sum() > 2 * background.sum()
        and np.count_nonzero(peak > np.maximum(2 * background, floor)) >= 3
    )


def confirmed(obs, hits, *, repeats=None):
    """Require an audible transient or a new pitch, not a fluctuating model score."""
    if not hits:
        return []
    evidence = obs.get("attack_evidence")
    if evidence is None:
        evidence = attack_evidence(obs["stereo"])
    frame = obs["frame"]
    keep = []
    for k, p, v in hits:
        col = frame[:, p - 21]
        before = col[max(0, k - 9) : max(0, k - 2)].mean() if k > 2 else 0.0
        after = col[k : k + 7].mean()
        burst = evidence[2 * k]
        if burst or (after - before > 0.35 and after > 0.48):
            keep.append((k, p, v))
        elif (
            repeats is not None
            and obs["onset"][k, p - 21] > 0.5
            and obs["offset"][max(0, k - 4) : k + 5, p - 21].max() > 0.5
        ):
            # Re-striking a ringing string may not raise the overall level.
            repeats.append((k, p, v))
    return keep


def groups(obs, hits=None, *, attack_times=None):
    rows = []
    for k, p, v in attacks(obs) if hits is None else hits:
        if not rows or k - rows[-1][0][0] > 6:
            rows.append([])
        rows[-1].append((k, p, v))
    x = obs["stereo"]
    result = []
    level = np.std(x[: len(x) // 320 * 320].reshape(-1, 320, 2), axis=(1, 2))
    floor = np.percentile(level, 80) * 0.035
    for row in rows:
        k = int(max(row, key=lambda q: q[2])[0])
        if level[k // 2 : k // 2 + 6].max(initial=0) < floor:
            continue
        clip = x[k * 160 : k * 160 + 1920]
        if len(clip) < 800:
            continue
        z = abs(np.fft.rfft(clip * np.hanning(len(clip))[:, None], 4096, axis=0))
        keys = np.array([p for _, p, _ in row])
        bins = np.rint(440 * 2 ** ((keys - 69) / 12) * 4096 / 16000).astype(int)
        peaks = z[bins[:, None] + np.arange(-2, 3)].max(1)
        levels = np.linalg.norm(peaks, axis=1) / (
            np.linalg.norm(z, axis=1).max() + 1e-9
        )
        pan = (peaks[:, 1] - peaks[:, 0]) / (peaks.sum(1) + 1e-10)
        keep = {}
        for (_, p, v), amp, pos in zip(row, levels, pan, strict=True):
            if p < 40:
                from melody_evidence import prominence

                strength, gain = prominence(obs["waveform"], k / 100, p)
                if (
                    strength < 0.22
                    or gain < 1.3
                    or v < 0.4
                    or (p + 12 in keys and strength < 0.5)
                ):
                    continue
            if v < 0.32 and amp < 0.1:
                continue
            if v < 0.38 and any(p - d in keys for d in (12, 19, 24)) and amp < 0.27:
                continue
            keep[p] = (v * (0.75 + 0.25 * amp), float(pos))
        if not keep:
            continue
        pitches = sorted(sorted(keep, key=lambda p: -keep[p][0])[:6])
        # Measure pan at the strongest attack, but time the chord at the
        # median string onset, independent of strum direction and accents.
        if len(pitches) > 1:
            k = round(np.median([h for h, p, _ in row if p in pitches]))
        if attack_times is not None:
            attack_times[k / 100] = {p: h for h, p, _ in row if p in pitches}
        result.append((k / 100, pitches, keep))
    return result


def partial_strength(rows, waveform):
    """Relative harmonic magnitude within a chord and its local phrase."""
    from scipy.fft import rfft
    from scipy.ndimage import median_filter

    if not rows:
        return []
    size = 1920
    window = np.hanning(size).astype(np.float32)
    wave = np.pad(waveform, (0, size))
    partials = np.arange(1, 9)
    offsets = np.arange(-2, 3)
    levels = []
    for t, pitches, _ in rows:
        j = round(t * 16000)
        spectrum = abs(rfft(wave[j : j + size] * window, 4096))
        freq = 440 * 2 ** ((np.asarray(pitches) - 69) / 12)
        bins = np.rint(freq[:, None] * partials * 4096 / 16000).astype(int)
        # Ignore partials above Nyquist rather than attributing them to the last bin.
        mag = spectrum[(bins[:, :, None] + offsets).clip(0, 2048)].max(axis=2)
        mag[bins > 2048] = 0
        levels.append(np.linalg.norm(mag, axis=1))
    reference = median_filter(np.concatenate(levels), size=51)
    result = []
    start = 0
    for (_, pitches, _), energy in zip(rows, levels, strict=True):
        rms = np.linalg.norm(energy) / len(pitches) ** 0.5
        relative = energy / np.maximum(reference[start : start + len(pitches)], 1e-10)
        weights = relative * np.sqrt(energy / max(rms, 1e-10))
        result.append(dict(zip(pitches, weights.tolist(), strict=True)))
        start += len(pitches)
    return result


def refine_voices(rows, route, pulse, waveform, frame, *, extra=()):
    """Re-evaluate only notes near an independently moving second voice."""
    from playing_position import placements
    from spatial_lead import chord_voices, preserve_register, single_hand

    if len({tuple(b) for a, b in route if a and b}) < 2:
        return route
    tuning = (min(40, min(keys[0] for _, keys, _ in rows)), *STANDARD[1:])
    strength = partial_strength(rows, waveform)
    proposed = separate(rows, pulse, strength=strength)
    proposed = single_hand(rows, proposed, pulse, frame)
    proposed = chord_voices(rows, proposed, pulse)
    # Center notes are merged after routing. Protect each attack and its
    # sustain locally, including the approach to and exit from the phrase.
    protected = np.zeros(len(rows), dtype=bool)
    if extra:
        times = np.array([r[0] for r in rows])
        for start, stop, *_ in extra:
            a = times.searchsorted(start - pulse)
            b = times.searchsorted(stop + pulse, side="right")
            protected[a:b] = True
    result = list(route)
    for i, ((t, _, _), (_, old), (_, lead)) in enumerate(
        zip(rows, route, proposed, strict=True)
    ):
        if old == lead or protected[i]:
            continue
        near = [
            j
            for j in range(max(0, i - 24), min(i + 25, len(rows)))
            if j != i and abs(rows[j][0] - t) <= 4 * pulse
        ]
        if len({tuple(route[j][1]) for j in near if all(route[j])}) < 2:
            continue
        if lead:
            # An accent cannot start a new phrase or move an entire chord.
            if len(lead) != 1 or strength[i][lead[0]] < max(
                1, max(strength[i].values())
            ):
                continue
            if not any(
                route[j][1]
                and abs(lead[0] - route[j][1][-1]) <= 5
                and abs(rows[j][0] - t) <= 2 * pulse
                for j in near
            ):
                continue
        else:
            # A quiet line can be intentional. Keep connected notes and
            # only absorb isolated detections into a playable chord.
            if any(route[j][1] and abs(rows[j][0] - t) <= pulse for j in near):
                continue
        if not all(
            not pitches or placements(tuple(pitches), tuning, 0)
            for pitches in proposed[i]
        ):
            continue
        result[i] = proposed[i]
    return preserve_register(rows, route, result, pulse)


def separate(rows, pulse, *, strength=None, joint=None):
    """Track both hands over a phrase. A playable chord stays together
    unless its upper voice moves independently or occupies another stereo position."""
    from playing_position import placements

    def possible(keys):
        return not keys or bool(placements(tuple(keys), STANDARD, 0))

    if joint is None and all(len(keys) == 1 for _, keys, _ in rows):
        return [(keys, []) for _, keys, _ in rows]

    states = []
    trace = []
    prev = []
    for i, (t, keys, info) in enumerate(rows):
        candidates = []
        nearby = [r for r in rows[max(0, i - 10) : i + 11] if abs(t - r[0]) < 2 * pulse]
        splits = []
        for _, other, _ in nearby:
            if (
                len(other) > 1
                and len(keys) > 1
                and abs(other[0] - keys[0]) <= 2
                and abs(other[-1] - keys[-1]) >= 2
            ):
                splits.append(other[-1])
        upper = keys[-1]
        if joint is not None:
            from tonal_context import CHORDS

            j = int(np.argmin(abs(joint["time"] - t)))
            solo, chord = joint["lead"][j], joint["chord"][j]
        contrast = (
            abs(info[upper][1] - np.median([info[p][1] for p in keys[:-1]]))
            if len(keys) > 1
            else 0
        )
        for n in range(min(2, len(keys)) + 1):
            low, high = (keys[:-n], keys[-n:]) if n else (keys, [])
            if not low and len(keys) > 1:
                continue
            cost = 0.0
            if high:
                cost = 0.92 + 0.5 * (n - 1)
                if not low:
                    cost = 0.55
                elif upper - low[-1] >= 5 and upper - keys[0] >= 12:
                    cost -= min(0.95, 0.32 * len(set(splits)))
                    cost -= min(0.9, contrast * 1.9)
                    if upper - low[-1] >= 10:
                        cost -= 0.38
                if upper < 55:
                    cost += 0.8
                if strength is not None:
                    # Limit a loud transient's influence on the hand path.
                    weight = strength[i][upper]
                    if weight > 1:
                        cost -= min(1.6, weight - 1)
                    elif low:
                        cost += min(0.9, 1 - weight)
            if joint is not None:
                if solo in keys and solo >= 36:
                    confidence = joint["confidence"][j] * joint["ratio"][j, solo-36]
                    cost += confidence * (-1.5 if solo in high else 1)
                if chord < 24 and joint["pattern"][j] and (not joint.get("double_stops") or solo in keys):
                    cost += .35 * sum(CHORDS[chord, q % 12] for q in high if q != solo)
                    cost += .35 * sum(not CHORDS[chord, q % 12] for q in low)
            if not possible(low) or not possible(high):
                cost += 3
            candidates.append((low, high, cost))
        if not prev or t - rows[i - 1][0] > 2 * pulse:
            back = [int(np.argmin(states)) if prev else 0] * len(candidates)
            states = [r[2] for r in candidates]
        else:
            scores = []
            back = []
            for low, high, cost in candidates:
                options = []
                for (a, b, _), prior in zip(prev, states, strict=True):
                    move = 0.0
                    if high and b:
                        move += min(0.9, 0.045 * abs(high[-1] - b[-1])) - 0.35
                    elif bool(high) != bool(b):
                        move += 0.38
                    if low and a:
                        move += min(1.4, 0.095 * abs(low[0] - a[0]))
                    if not low and b and high:
                        move -= 0.32
                    options.append(prior + move)
                back.append(int(np.argmin(options)))
                scores.append(cost + min(options))
            states = scores
        trace.append((candidates, back))
        prev = candidates
    if not rows:
        return []
    best = int(np.argmin(states))
    route = []
    for candidates, back in reversed(trace):
        route.append(candidates[best][:2])
        best = back[best]
    from spatial_lead import retain_voices

    return retain_voices(rows, route[::-1], pulse)


def releases(onsets, frame, offset, *, other_attacks=frozenset(), pulse=None):
    """Use a distinct release peak within the lifetime of the detected pitch."""
    result = []
    for start, end, pitch, velocity in frame_releases(onsets, frame, offset):
        begin, limit = round(start * 100), round(end * 100)
        first = begin + 4
        col = offset[:, pitch - 21]
        window = col[first : limit + 1]
        if len(window):
            peak = first + int(window.argmax())
            # An isolated peak can precede the collapse of the frame posterior.
            # Do not snap to the rising edge of a later note's offset.
            if col[peak] > 0.5 and col[peak] == col[peak - 4 : peak + 5].max():
                # A shared pitch detector can emit an offset at a unison
                # attack by the other player. Keep the tracked sustain if
                # that ambiguous peak is closer to the start than the end.
                ambiguous = (
                    pulse is not None
                    and limit - peak > pulse * 100
                    and 2 * peak < begin + limit
                    and any(
                        (k, pitch) in other_attacks for k in range(peak - 6, peak + 7)
                    )
                )
                if not ambiguous:
                    end = peak / 100
        result.append((start, end, pitch, velocity))
    return result


def detected_rows(obs, *, attack_times=None):
    hits = attacks(obs)
    repeats = []
    clear = confirmed(obs, hits, repeats=repeats)
    rows = groups(
        obs, sorted(clear + repeats) if repeats else clear, attack_times=attack_times
    )
    return hits, clear, repeats, rows


def hand_onsets(rows, route, attack_times, extra=()):
    """Time independent hands from their own strings within each detected attack."""
    from playing_position import placements

    joined = {t for t, *_ in extra}
    tunings = [
        (min([40] + [pair[i][0] for pair in route if pair[i]]), *STANDARD[1:])
        for i in (0, 1)
    ]
    hands = ([], [])
    for (t, _, info), choice in zip(rows, route, strict=True):
        # Keep center joins and infeasible grips simultaneous so balance_chords
        # can redistribute strings before the left-hand position search.
        independent = (
            all(choice)
            and t not in joined
            and all(
                placements(tuple(keys), tuning, 0)
                for keys, tuning in zip(choice, tunings, strict=True)
            )
        )
        for hand, keys in zip(hands, choice, strict=True):
            if not keys:
                continue
            start = t
            if independent:
                times = attack_times[t]
                start = round(np.median([times[p] for p in keys])) / 100
            hand.extend((start, p, 0.3 + 0.55 * info[p][0]) for p in keys)
    return hands


def restore_attacks(hands, obs, hits, clear, repeats, extra):
    """Insert phase-supported strikes without changing existing hand assignments."""
    from playing_position import placements

    known = set(clear) | set(repeats)
    missing = [
        h
        for h in hits
        if h not in known and h[2] >= 0.4 and phase_attack(obs["stereo"], h[0], h[1])
    ]
    if not missing:
        return hands
    output = [list(hand) for hand in hands]
    rows = [{}, {}]
    for role, hand in enumerate(hands):
        for t, p, _ in hand:
            rows[role].setdefault(t, set()).add(p)
    for t, _, p, _ in extra:
        rows[1].setdefault(t, set()).add(p)
    times = [np.array(sorted(row)) for row in rows]
    for t, keys, info in groups(obs, missing):
        context = [
            axis[axis.searchsorted(t - 0.75) : axis.searchsorted(t + 0.751)]
            for axis in times
        ]
        for p in keys:
            if any(
                p in rows[i][u] and abs(t - u) < 0.075
                for i in range(2)
                for u in context[i]
            ):
                continue
            options = []
            for i, nearby in enumerate(context):
                if not len(nearby):
                    continue
                u = min(nearby, key=lambda u: abs(t - u))
                start = float(u) if abs(t - u) <= 0.04 else t
                grip = rows[i].get(start, set()) | {p}
                if not placements(
                    tuple(sorted(grip)), (min(40, min(grip)), *STANDARD[1:]), 0
                ):
                    continue
                distance = min(
                    abs(p - q) + 6 * abs(t - s) for s in nearby for q in rows[i][s]
                )
                options.append((distance, i, start))
            if options:
                _, role, start = min(options)
                rows[role].setdefault(start, set()).add(p)
                output[role].append((start, p, 0.3 + 0.55 * info[p][0]))
    return [sorted(hand) for hand in output]


def restore_moved_releases(parts, cuts):
    """A later brush in the accompaniment cannot stop a relocated solo note."""
    if not cuts:
        return parts
    result = [list(part) for part in parts]
    for role, part in enumerate(parts):
        for i, (t, end, p, v) in enumerate(part):
            intended = cuts.get((1 - role, t, p, end))
            if intended is None or not any(
                a == end and q == p for a, _, q, _ in parts[1 - role]
            ):
                continue
            # Preserve the next articulation on the destination guitar.
            stop = min((a for a, _, q, _ in part if a > t and q == p), default=intended)
            if stop > end:
                result[role][i] = (t, min(stop, intended), p, v)
    return result


def shared_parts(obs, ctx):
    from chord_reattack import complete_brushes, restore_strings, sustained_decay
    from spatial_lead import (
        chord_voices,
        follow_pan,
        merge_voices,
        recover,
        single_hand,
    )
    from voice_timbre import by_timbre

    attack_times = {}
    joint = None
    detector = obs
    if "joint_bass" in obs:
        from lead_phrases import joint_attacks, joint_score

        if "mask_task" in obs:
            obs["role_wave"] = obs.pop("mask_task").result()
        joint = joint_score(obs, ctx)
        if joint is not None:
            obs["joint"] = joint
            detector = joint_attacks(obs, joint)
    hits, clear, repeats, rows = detected_rows(detector, attack_times=attack_times)
    reference = groups(obs, clear) if repeats else None
    center = obs.get("center")
    extra = []
    if center is not None:
        recovered = recover(obs, attacks(center), hits)
        extra = releases(
            [(float(k) / 100, p, 0.3 + 0.55 * v) for k, p, v in recovered],
            center["frame"],
            center["offset"],
        )
    from chord_reattack import picking_phrases

    times = np.array([t for t, _, _ in rows])
    separate_attacks = [n for n in extra if not np.any(abs(times - n[0]) < .065)]
    rows, _, single = picking_phrases(
        rows, obs, independent=bool(obs.get("displaced") or len(separate_attacks) > .1 * len(rows))
    )
    if single:
        if joint is not None:
            obs.pop("role_wave", None)
        onsets = [(t, p, .3 + .55 * info[p][0])
                  for t, keys, info in rows for p in keys]
        notes = releases(onsets, obs["frame"], obs["offset"])
        return [sorted(notes + separate_attacks), []]
    pulse = float(np.median(np.diff(ctx.ticks)))
    route = separate(rows, pulse, joint=joint)
    if not extra:
        route = single_hand(rows, route, pulse, obs["frame"])
    route = chord_voices(rows, route, pulse)
    route = refine_voices(
        rows, route, pulse, obs["waveform"], obs["frame"], extra=extra
    )
    route = by_timbre(
        rows, route, pulse, obs["waveform"], obs["frame"], STANDARD, extra=extra
    )
    route = follow_pan(rows, route, reference=reference)
    if extra:
        bass = min((keys[0] for _, keys, _ in rows), default=40)
        route, extra = merge_voices(rows, route, extra, (min(40, bass), *STANDARD[1:]))
    parts = []
    from lead_grips import restore_backing

    route = restore_backing(rows, route, pulse)
    contour = None
    if "mask_task" in obs:
        obs["role_wave"] = obs.pop("mask_task").result()
    if "role_wave" in obs:
        from lead_mask import separate_chords

        route = separate_chords(rows, route, obs["role_wave"], extra)
    if joint is not None:
        from lead_phrases import joint_hands, project_pairs

        route = joint_hands(rows, joint, route)
        obs["joint_pairs"] = project_pairs(rows, route, joint["pairs"], attack_times, extra)
        if obs.get("verify_solo") and "role_wave" in obs:
            from lead_phrases import verify_solo

            if obs.get("solo_contour") and np.any(obs["role_wave"][:, 1]):
                from solo_contour import track

                contour = track(np.ascontiguousarray(obs["role_wave"][:, 1], dtype="f"))
            obs["joint_pairs"].update(
                verify_solo(rows, route, obs["role_wave"], extra, contour=contour)
            )
    hands = hand_onsets(rows, route, attack_times, extra)
    hands = restore_attacks(hands, obs, hits, clear, repeats, extra)
    hands = sustained_decay(hands, obs)
    if contour is not None:
        from lead_phrases import recover_parallel_voice, recover_solo_attacks

        obs["joint_pairs"].update(recover_solo_attacks(hands, extra, obs, contour))
        obs["joint_pairs"].update(recover_parallel_voice(hands, extra, obs, pulse))
    original = hands
    pairs = [{}, {}]
    hands = complete_brushes(hands, obs, STANDARD, extra=extra, pairs=pairs)
    obs["paired_strokes"] = pairs
    if obs.get("check_strings"):
        hands = restore_strings(hands, obs, pulse, STANDARD, extra=extra)
    for role, onsets in enumerate(hands):
        other = {(round(t * 100), p) for t, p, _ in hands[1 - role]}
        pending = pairs[role]
        pairs[role] = pair_releases(pending, obs, other_attacks=other, pulse=pulse)
        notes = releases(
            onsets, obs["frame"], obs["offset"], other_attacks=other, pulse=pulse
        )
        added = {(t, p) for t, p, _ in onsets} - {(t, p) for t, p, _ in original[role]}
        affected = {(t, p): e for t, e, p, _ in notes if (e, p) in added}
        if affected:
            pitches = {p for _, p in affected}
            before = releases(
                [n for n in original[role] if n[1] in pitches],
                obs["frame"],
                obs["offset"],
                other_attacks=other,
                pulse=pulse,
            )
            for t, end, p, _ in before:
                cut = affected.get((t, p))
                if cut is not None and end > cut:
                    obs.setdefault("brush_cuts", {})[role, t, p, cut] = end
        if role == 1 and extra:
            notes.extend(extra)
            notes.sort()
        parts.append(notes)
    return parts


def pair_releases(pending, source, **kwargs):
    if not pending:
        return {}
    candidates = [(t, p, v) for t, (_, p, v) in pending.items()]
    return {
        t: (*pending[t], end)
        for t, end, _, _ in releases(
            candidates, source["frame"], source["offset"], **kwargs
        )
    }


def ringing_end(stereo, start, end, pitch, limit):
    """Follow a decaying string into an attack-free interval."""
    if min(end - start, limit - end) < 0.4:
        return end
    rate = 16000
    hop = 800
    width = 3200
    stop = round(end * rate)
    # Include the last 250 ms as the reference for this release.
    clip = stereo[stop - 5 * hop : round(limit * rate)]
    if len(clip) < width + hop:
        return end
    windows = np.lib.stride_tricks.sliding_window_view(clip, width, axis=0)[::hop]
    hz = 440 * 2 ** ((pitch - 69) / 12)
    bins = np.rint(hz * np.arange(1, 6) * 4096 / rate).astype(int)
    bins = bins[bins < 2040]
    if len(bins) < 2:
        return end
    from scipy.fft import rfft

    taper = np.hanning(width).astype("f")
    for i in range(0, len(windows), 32):
        spec = abs(rfft(windows[i : i + 32] * taper, 4096)).max(axis=1)
        partials = spec[:, bins[:, None] + np.arange(-2, 3)].max(2)
        sides = spec[:, bins[:, None] + np.array([-6, 6])].max(2)
        peak = spec.max(1)
        if i == 0:
            ref = partials[:2].mean(0)
            # Two clear peaks must already be present before the release.
            keep = (ref > 0.07 * peak[:2].max()) & (ref > 2 * sides[:2].mean(0))
            if keep.sum() < 2:
                return end
            prior = np.linalg.norm(ref[keep])
        for j, row in enumerate(partials):
            at = end + (i + j - 3) * hop / rate
            active = (
                keep
                & (row > 0.02 * ref)
                & (row > 2 * sides[j])
                & (row > 0.06 * peak[j])
            )
            energy = np.linalg.norm(row[keep])
            if active.sum() < 2 or energy > 1.5 * prior:
                return max(end, at) if at - end >= 0.15 else end
            prior = 0.75 * prior + 0.25 * energy
    return min(limit, at + hop / rate)


def gap_notes(gaps, model):
    """Transcribe corroborated fragments without changing the main model input."""
    from playing_position import placements

    device = next(model.parameters()).device.type
    regions = []
    for offset, clip in gaps:
        if len(clip) < 22050:
            continue
        stereo = resample_poly(clip, 160, 441, axis=0)
        wave = mono(stereo)
        wave *= min(0.98 / max(abs(wave).max(), 1e-8), 0.1 / max(wave.std(), 1e-8))
        pred = infer(model, wave, device)
        source = {
            "stereo": stereo,
            "waveform": wave,
            "frame": pred["frame_output"],
            "onset": pred["reg_onset_output"],
            "offset": pred["reg_offset_output"],
            "attack_evidence": attack_evidence(stereo),
        }
        rows = groups(source, confirmed(source, attacks(source)))
        onsets = []
        for t, keys, scores in rows:
            if t < 0.05 or not source["attack_evidence"][round(t * 200)]:
                continue
            keys = tuple(p for p in keys if p >= 40 and scores[p][0] >= 0.25)
            if keys and placements(keys, STANDARD, 0):
                onsets.extend((t, p, 0.3 + 0.55 * scores[p][0]) for p in keys)
        notes = releases(onsets, source["frame"], source["offset"])
        regions.append((offset / 44100, wave, notes))
    return regions


def fill_gaps(parts, obs):
    """Allow a phrase only in otherwise unoccupied time on both guitars."""
    occupied = [(a, b) for part in parts for a, b, *_ in part]
    added = []
    for start, wave, notes in obs["gap_notes"]:
        free = []
        for a, b, p, v in notes:
            t = round(start + a, 4)
            end = min(start + b, start + len(wave) / 16000)
            if end - t < 0.06 or any(
                u < end + 0.06 and e > t - 0.06 for u, e in occupied
            ):
                continue
            free.append((t, end, p, v))
        if len({n[0] for n in free}) < 3:
            continue
        for a, b, *_ in free:
            k = round(a * 16000)
            j = k - round(start * 16000)
            size = min(round(b * 16000) - k, len(wave) - j, len(obs["waveform"]) - k)
            obs["waveform"][k : k + size] = wave[j : j + size]
            occupied.append((a, b))
        added.extend(free)
    return (sorted([*parts[0], *added]), parts[1]) if added else parts


def tabgen_parts(obs):
    """Run upstream TabGen transcription and DP directly on each guitar."""
    import soundfile as sf
    from playable_preview import playable
    from tabgen.core.fretting.dp import _group_frames, assign_frets, guitar_config
    from tabgen.core.transcription.basic_pitch import transcribe

    result = []
    with TemporaryDirectory() as folder:
        for role, source in enumerate(obs.get("sources", [obs])):
            path = Path(folder) / f"{role}.wav"
            sf.write(path, source["waveform"], 16000, subtype="FLOAT")
            transcription, _ = transcribe(path, "guitar")
            notes = transcription.note_events.notes
            if not notes:
                continue
            tuning = list(STANDARD)
            tuning[0] = min([40] + [n.pitch_midi for n in notes if n.pitch_midi >= 35])
            config = guitar_config(tuning_midi=tuning)
            fitted = assign_frets(notes, config)
            positions = {id(a.note): (6-a.string, a.fret) for a in fitted.assignments}
            groups, path_rows = [], []
            for frame in _group_frames(notes, config.simultaneity_epsilon_s):
                t = frame[0].start_s
                chord, row = [], []
                for n in sorted(frame, key=lambda n: -n.confidence):
                    if id(n) not in positions:
                        continue
                    placement = (len(chord), *positions[id(n)])
                    if playable([*row, placement]):
                        row.append(placement)
                        chord.append((t, n.end_s, n.pitch_midi, n.velocity))
                if row:
                    groups.append(Attack(t, None, None, None, chord))
                    path_rows.append(row)
            played, _ = sustain(groups, path_rows)
            if played:
                setup = {
                    "tuning": tuning,
                    "capo": 0,
                    "cost": 0.0,
                    "role": f"Гитара {role + 1}",
                    "sources": {g.time: role for g in groups},
                }
                verify(played, setup)
                print(f"TabGen {role+1}: {len(notes)} -> {len(played)}")
                result.append((setup, played))
    return result


def arrange(obs, ctx, *, losses=None):
    from spatial_lead import balance_chords

    if "sources" in obs:
        from chord_reattack import complete_brushes, picking_phrases, sustained_decay

        if "role_wave" in obs and "joint_bass" in obs:
            from lead_phrases import joint_score

            joint = joint_score(obs, ctx)
            if joint is not None:
                obs["joint"] = joint
        hands = []
        for index, source in enumerate(obs["sources"]):
            rows = detected_rows(source)[-1]
            if obs.get("masked"):
                from spatial_lead import remove_spill

                rows = remove_spill(rows, source, obs["sources"][1 - index])
            rows, _, _ = picking_phrases(rows, source)
            onsets = [
                (t, p, 0.3 + 0.55 * info[p][0])
                for t, pitches, info in rows
                for p in pitches
            ]
            hands.append(sustained_decay([onsets], source)[0])
        pairs = [{}, {}]
        hands = complete_brushes(
            hands, obs, STANDARD, extra=obs.get("displaced", ()), pairs=pairs
        )
        parts = [
            releases(hand, source["frame"], source["offset"])
            for hand, source in zip(hands, obs["sources"], strict=True)
        ]
        # Order by simultaneous strings, never by channel or instrument type.
        order = sorted(
            range(2),
            key=lambda i: len(parts[i]) - len({n[0] for n in parts[i]}),
            reverse=True,
        )
        parts = [parts[i] for i in order]
        obs["paired_strokes"] = [
            pair_releases(pairs[i], obs["sources"][i]) for i in order
        ]
    else:
        order = [0, 0]
        from harmonic_line import recover_line

        parts = shared_parts(obs, ctx)
        foreground = list(obs.get("displaced", ()))
        if obs.get("joint_pairs"):
            foreground.extend(n for n in parts[1] if n[2] in obs["joint_pairs"].get(n[0], ()))
        primary = obs.pop("primary_task", None)
        parts = recover_line(
            parts,
            obs["stereo"],
            obs.get("displaced", ()),
            captured=foreground,
            phrases=primary.result() if primary is not None else None,
        )
        if "role_wave" in obs:
            from harmonic_line import complete_line

            masked = obs.pop("phrase_task", None)
            parts = complete_line(
                parts,
                obs["stereo"],
                obs["role_wave"],
                obs.get("displaced", ()),
                captured=foreground,
                phrases=masked.result() if masked is not None else None,
            )
    if obs.get("displaced"):
        from misplaced_lead import reserve

        bass = min((n[2] for part in parts for n in part), default=40)
        parts = reserve(parts, obs["displaced"], (min(40, bass), *STANDARD[1:]))
    parts = balance_chords(parts)
    if "sources" not in obs:
        from lead_grips import separate_grips, uncross_phrase

        parts = separate_grips(parts, foreground=foreground)
        if "role_wave" in obs:
            from lead_mask import join_single_lines, reconnect_repeats

            parts = reconnect_repeats(parts, obs["role_wave"])
            if obs.get("lead_links"):
                from harmonic_line import link_attacks

                parts = link_attacks(
                    parts, obs["lead_links"], obs["role_wave"], obs["stereo"]
                )
            parts = join_single_lines(parts, obs["role_wave"], foreground)
            parts = uncross_phrase(parts, obs["role_wave"], foreground)
        parts = restore_moved_releases(parts, obs.get("brush_cuts"))
    if obs.get("gap_notes"):
        parts = fill_gaps(parts, obs)
    if "sources" not in obs and "role_wave" in obs:
        from harmonic_line import restore_filtered

        obs["filtered_curves"] = {}
        parts = restore_filtered(
            parts, obs["role_wave"], foreground, obs["filtered_curves"]
        )
        from lead_grips import phrase_roles, rhythm_path

        parts = phrase_roles(
            parts, obs["role_wave"], float(np.median(np.diff(ctx.ticks))), foreground
        )
        parts = rhythm_path(parts, ctx.ticks, obs["role_wave"], foreground)
    if "sources" not in obs:
        from lead_grips import reachable_changes

        parts = reachable_changes(parts, obs.get("displaced", ()))
    from chord_reattack import merge_sustains

    sources = obs.get("sources", (obs, obs))
    parts = [
        merge_sustains(notes, sources[order[i]], parts[1 - i])
        for i, notes in enumerate(parts)
    ]
    if "sources" not in obs and all(parts):
        from lead_grips import octave_reach, parallel_octaves

        pulse = float(np.median(np.diff(ctx.ticks)))
        parts = parallel_octaves(parts, pulse, foreground)
        parts = octave_reach(parts, pulse, foreground)
        if obs.get("solo_contour"):
            from lead_phrases import reunite_grips

            parts = reunite_grips(parts, pulse, foreground)
    attacks_at = np.unique([t for part in parts for t, *_ in part])
    out = []
    for role, notes in enumerate(parts):
        if not notes:
            continue
        by_time = {}
        for t, end, p, v in notes:
            by_time.setdefault(t, []).append((t, max(t + 0.055, end), p, v))
        seq = []
        for t, chord in by_time.items():
            score = np.zeros(88)
            for _, _, p, v in chord:
                score[p - 21] = v
            seq.append(Attack(t, score, score, score, chord))
        low = min(n[2] for n in notes)
        tuning = (min(40, low), *STANDARD[1:])
        setup, path = plan(
            seq, {"tuning": list(tuning), "capo": 0, "cost": 0.0}, preserve_ringing=True
        )
        played, cuts = sustain(seq, path)
        if cuts:
            from playable_preview import restore_sustains

            restore_sustains(seq, played, setup)
        source = obs["sources"][order[role]] if "sources" in obs else obs
        if "stereo" in source:
            stereo = source["stereo"]
            for note in played:
                t, end, p = note[:3]
                if end - t < 0.4:
                    continue
                j = attacks_at.searchsorted(end)
                limit = attacks_at[j] if j < len(attacks_at) else len(stereo) / 16000
                extended = ringing_end(stereo, t, end, p, limit)
                if extended > end:
                    note[1] = extended
                    obs.setdefault("ringing", {})[role, t, p] = end
        steady_positions(played, setup)
        reattacks = {}
        if "paired_strokes" in obs:
            from chord_reattack import apply_pairs, keep_moving_string

            reattacks = apply_pairs(
                played, obs["paired_strokes"][role], parts[1 - role]
            )
            keep_moving_string(played)
        stable_octaves(played, setup)
        verify(played, setup)
        if losses is not None:
            placed = {(t, p): end for t, end, p, *_ in played}
            for group in seq:
                for t, end, p, _ in group.notes:
                    # The new pick ends a sustain on the same string.
                    end = min(end, reattacks.get((t, p), end))
                    actual = placed.get((t, p))
                    if actual is None or actual < end:
                        losses.append(
                            (
                                len(out) + 1,
                                round(t, 4),
                                p,
                                round(end, 4),
                                "" if actual is None else round(actual, 4),
                                "Пропущена" if actual is None else "Укорочена",
                            )
                        )
        setup.update(
            role="Гитара " + str(role + 1), sources={g.time: order[role] for g in seq}
        )
        out.append((setup, played))
    return out


def export_score(obs, ctx, dest, title, *, on_arranged=None, on_score=None):
    from collections import Counter
    from xml.etree import ElementTree as ET

    from gp6_titles import prepare_gp6
    from guitar_expression import analyse, annotate
    from metrical_score import build_score, timeline
    from score_cleanup import unpack
    from score_xml import HEADER

    losses = []
    if os.environ.get("FREETUNE_TABGEN") == "1":
        out = tabgen_parts(obs)
        if "joint_bass" in obs:
            from lead_phrases import joint_score

            if "mask_task" in obs:
                obs["role_wave"] = obs["mask_task"].result()
            joint = joint_score(obs, ctx)
            if joint is not None:
                obs["joint"] = joint
    else:
        out = arrange(obs, ctx, losses=losses)
    if not out:
        raise ValueError("Не удалось распознать гитару")
    duration = len(obs["waveform"]) / 16000
    origin = min(n[0] for _, notes in out for n in notes)
    if "singing" in obs:
        from direct_band import arrange_band, song_drums
        from direct_voice import Singing, finish_analysis

        displaced = {(t, p) for t, _, p, _ in obs.get("displaced", ())}
        played_lead = [
            (t, end, p)
            for _, notes in out
            for t, end, p, *_ in notes
            if (t, p) in displaced
        ]
        singing = finish_analysis(obs["singing"].result())
        if isinstance(singing, Singing):
            obs["vocal_audio"] = singing.audio
        elif len(singing) == 6:
            obs["vocal_audio"] = singing[5]
        bass_events = obs["bass_task"].result() if "bass_task" in obs else []
        if bass_events and "joint" in obs:
            from lead_phrases import joint_bass_events

            bass_events = joint_bass_events(bass_events, obs["joint_bass"], obs["joint"])
        if bass_events:
            origin = min(origin, bass_events[0]["start"])
        origin, (grid, events, hits) = arrange_band(
            singing,
            obs["percussion"].result(),
            ctx,
            duration,
            origin,
            played_lead=played_lead,
            vocal_support=obs.get("vocal_support"),
            include_toms=on_score is None,
        )
        obs["band"] = grid, events, song_drums(grid, hits)
        if bass_events:
            from bass_score import arrange as arrange_bass

            obs["bass"] = arrange_bass(bass_events, obs["band"][0])
    axis, bars = timeline(ctx, duration, origin)
    dest.mkdir(parents=True, exist_ok=False)
    xml_only = os.environ.get("FREETUNE_EDITOR_XML") == "1"
    if not xml_only:
        with (dest / "Fingering.csv").open("w", encoding="utf-8-sig", newline="") as file:
            writer = csv.writer(file, delimiter=";")
            writer.writerow(
                [
                    "Гитара",
                    "Начало, с",
                    "MIDI",
                    "Конец до аппликатуры, с",
                    "Конец после, с",
                    "Результат",
                ]
            )
            writer.writerows(losses)

    def layer_for(index, source):
        # Compare accents against attacks of this player. Including the
        # other player's timing can make ordinary picks sound accented.
        times = np.array(
            sorted(
                {
                    t
                    for setup, notes in out
                    for t, *_ in notes
                    if setup["sources"][t] == index
                }
            )
        )
        idx = np.rint(times * 100).astype(int)
        onset = source["onset"]
        window = onset[np.clip(idx[:, None] + np.arange(-4, 5), 0, len(onset) - 1)]
        wave = source["waveform"]
        return {
            "delay": window.argmax(1) - 4,
            "accent": np.array([np.std(wave[k * 160 : k * 160 + 1280]) for k in idx]),
            "time": times,
            "waveform": wave,
            "lead_waveform": obs.get("lead_waveform"),
            "lead_attacks": {(t, p) for t, _, p, _ in obs.get("displaced", [])},
            "score": onset[np.minimum(len(onset) - 1, idx)],
        }

    layers = [
        layer_for(i, source) for i, source in enumerate(obs.get("sources", [obs]))
    ]
    performances = [{} for _ in out]
    analyses = [
        analyse(
            setup,
            notes,
            layers,
            performance=details,
            filtered=obs.get("filtered_curves") if role == 1 else None,
        )
        for role, ((setup, notes), details) in enumerate(
            zip(out, performances, strict=True)
        )
    ]
    if on_arranged is not None:
        on_arranged(out, performances)
    # The MP3 worker reads the original performance concurrently.
    band = None
    if "band" in obs:
        grid, events, hits = obs["band"]
        band = grid, [e.copy() for e in events], [h.copy() for h in hits]
    root = build_score(
        title,
        ctx,
        duration,
        out,
        origin=origin,
        chord_names=[[] for _ in out],
        band=band,
    )
    if on_score is not None:
        return on_score(ctx, duration, out, analyses, root, band, obs["waveform"], obs.get("bass"))
    annotate(root, None if xml_only else dest, out, layers, analyses=analyses)
    tracks = [unpack(part)[0] for part in root.findall("part")] if not xml_only else []
    prepare_gp6(root, latin=True)
    if band is not None:
        from direct_band import append_band, timing_report

        if not xml_only:
            timing_report(dest / "Timing.csv", *band)
        append_band(root, *band, gp6=True, bass=obs.get("bass"))
    if xml_only:
        from score_cleanup import editor_score

        try:
            root = editor_score(root)
        except (ImportError, ValueError, KeyError) as error:
            print(f"Сохранена исходная нотация — {error}")
        name = title + ".xml"
    else:
        name = "GP6.xml"
    (dest / name).write_bytes(HEADER + ET.tostring(root, encoding="utf-8"))
    if xml_only:
        return
    with (dest / "Technique.csv").open("w", encoding="utf-8-sig", newline="") as file:
        write = csv.writer(file, delimiter=";").writerow
        write(
            [
                "Такт",
                "Начало, с",
                "Оценка",
                "Атаки 1",
                "Атаки 2",
                "Аккорды",
                "Лады",
                "Гитара 1",
                "Гитара 2",
            ]
        )
        for i, bar in enumerate(bars):
            counts = [
                Counter(
                    e["tick"]
                    for e in track
                    if bar["tick"] <= e["tick"] < bar["tick"] + bar["ticks"]
                )
                for track in tracks
            ]
            if len(counts) == 1:
                counts.append(Counter())
            modes = [
                "Пауза"
                if not c
                else "Созвучия"
                if sum(v >= 3 for v in c.values()) > len(c) / 2
                else "Мелодия / перебор"
                for c in counts
            ]
            write(
                [
                    i + 1,
                    round(axis[i * ctx.count], 4),
                    " + ".join(modes),
                    len(counts[0]),
                    len(counts[1]),
                    "",
                    "",
                    *modes,
                ]
            )
    return out


def render_guitars(obs, out, bank, gestures):
    from expression_preview import (
        articulate,
        follow_decay,
        lead_sustain,
        playback_positions,
    )
    from tabs_preview import RATE

    mix = np.zeros((len(obs["waveform"]), 2), dtype=np.float32)
    sources = obs.get("sources", [obs])
    dynamics = []
    for source in sources:
        levels = uniform_filter1d(source["waveform"] ** 2, 1280)
        dynamics.append((levels, max(1e-10, np.percentile(levels, 90))))
    lead = obs.get("lead_waveform")
    lead_ref = None
    if lead is not None:
        power_at = {
            t: float(np.mean(lead[round(t * 16000) : round(t * 16000) + 1280] ** 2))
            for t, *_ in obs["displaced"]
        }
        lead_ref = max(1e-10, np.percentile(list(power_at.values()), 90))
    for role, (setup, notes) in enumerate(out):
        for t, end, p, v, string, _ in notes:
            k = round(t * 100)
            index = setup["sources"][t] if len(sources) > 1 else 0
            levels, ref = dynamics[index]
            window = sources[index]["onset"][max(0, k - 4) : k + 5, p - 21]
            offset = max(0, k - 4) + window.argmax() - k if window.max() > 0.3 else 0
            details = gestures[role].get((t, p), {}) if gestures is not None else {}
            if details.get("displaced") or details.get("filtered"):
                offset = 0
            start = max(0, round(t * 16000) + offset * 160)
            stop = min(len(mix), round(end * 16000))
            if stop <= start:
                continue
            pitch, axis, sample = bank[string]
            step = RATE / 16000 * 2 ** ((p - pitch) / 12)
            j = np.arange(stop - start)
            pos = playback_positions(j, step, details.get("curve"))
            sound = articulate(
                np.interp(pos, axis, sample, right=0), details.get("marks", ()), p
            )
            if details.get("filtered"):
                sound = lead_sustain(sound, obs["role_wave"][start:stop, 1])
            elif not details.get("displaced") and not {"Dead", "Staccato"}.intersection(
                details.get("marks", ())
            ):
                sound = follow_decay(sound, sources[index]["waveform"][start:stop], p)
            release = obs.get("ringing", {}).get((role, t, p))
            if release is not None:
                # Bring the synthetic tail smoothly to rest, without changing
                # the pick transient or raising the level of a quiet decay.
                tail = max(0, round(release * 16000) - start)
                sound[tail:] *= (
                    np.cos(np.linspace(0, np.pi / 2, len(sound) - tail)) ** 2
                )

            power = levels[min(len(mix) - 1, start + 640)]
            relative = power / ref
            if details.get("displaced") and lead_ref is not None:
                relative = power_at[t] / lead_ref
                if not {"PM", "Dead", "Staccato"}.intersection(
                    details.get("marks", ())
                ):
                    sound = lead_sustain(sound, lead[start:stop])
            gain = v * np.clip(relative, 0.002, 3) ** 0.25
            gain *= 0.55 + 0.45 * np.sqrt(details.get("strength", 1.0))
            mix[start:stop, role] += sound * gain * np.minimum(1, (len(j) - j) / 160)
    return mix


def performance(obs, out, dest, samples=None, gestures=None):
    """Audition the played notes before metrical quantization."""
    import subprocess

    from expression_preview import align_pick
    from tabs_preview import RATE, recordings

    bank = []
    for pitch, x in samples if samples is not None else recordings():
        sample = align_pick(np.asarray(x, dtype=float), RATE)
        bank.append((pitch, np.arange(len(sample), dtype=float), sample))

    def encode(name, audio):
        scale = 0.93 / max(0.001, abs(audio).max())
        subprocess.run(
            [
                "ffmpeg",
                "-n",
                "-loglevel",
                "error",
                "-f",
                "f32le",
                "-ar",
                "16000",
                "-ac",
                str(1 if audio.ndim == 1 else 2),
                "-i",
                "-",
                "-b:a",
                "128k",
                str(dest / (name + ".mp3")),
            ],
            input=(audio * scale).astype("<f4", copy=False).tobytes(),
            check=True,
        )

    # Synthesize the independent backing while the guitar samples play.
    # Keep the mix order fixed because backing_gain depends on it.
    with ThreadPoolExecutor(3) as pool:
        guitars = pool.submit(render_guitars, obs, out, bank, gestures)
        jobs = []
        backing = []
        if "band" in obs:
            from direct_band import render_band

            for name, audio in render_band(
                len(obs["waveform"]),
                bank,
                *obs["band"],
                vocal_audio=obs.get("vocal_audio"),
                bass=obs.get("bass"),
            ):
                jobs.append(pool.submit(encode, name, audio))
                backing.append((name, audio))
        mix = guitars.result()
        jobs.extend(
            pool.submit(encode, f"Guitar{i + 1}", mix[:, i]) for i in range(len(out))
        )
        combined = mix + (0.5 if len(out) == 2 else 1.0) * mix[:, ::-1]
        if backing:
            from band_performance import backing_gain

            level = abs(combined).max()
            for name, audio in backing:
                gain = (
                    backing_gain(combined, audio)
                    if name == "VocalGuitar"
                    else 0.85 * level / max(abs(audio).max(), 1e-6)
                )
                combined += audio[:, None] * gain
        encode("Performance", combined)
        for job in jobs:
            job.result()


if __name__ == "__main__":
    from direct_cli import main

    main()
