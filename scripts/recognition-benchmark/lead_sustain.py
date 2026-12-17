from collections import Counter

import numpy as np
from fretboard import RATE
from notation import written_bars


def profile(audio, midi, t):
    k = round(t * RATE)
    if k < 1920 or k + 1920 > len(audio):
        return None
    block = audio[k - 1920 : k + 1920]
    f = 440 * 2 ** ((midi - 69) / 12)
    frames = np.lib.stride_tricks.sliding_window_view(block, 640)[::160] * np.hanning(640)
    carrier = np.sum(frames * np.exp(-2j * np.pi * f * np.arange(640) / RATE), axis=1)
    spec = abs(np.fft.rfft(frames))
    amp = abs(carrier)
    steps = carrier[1:] * carrier[:-1].conj()
    bend = abs(np.angle(steps[1:] * steps[:-1].conj()))
    # Compare upper partials with nearby frequencies in previous frames.
    high = spec[:, 60:240]
    band = np.maximum.reduce([high[:, :-2], high[:, 1:-1], high[:, 2:]])
    novelty = np.maximum(0, high[2:, 1:-1] - np.maximum(band[:-2], band[1:-1]))
    burst = np.linalg.norm(novelty, axis=1).max()
    return (
        amp.min() / (spec.max() + 1e-9),
        amp.min() / (amp.max() + 1e-9),
        bend[3:-3].max(),
        amp[10:].max() / (amp[:10].max() + 1e-9),
        burst / (amp.max() + 1e-9),
    )


def snap(audio, t):
    k = round(t * RATE)
    frames = np.lib.stride_tricks.sliding_window_view(audio[k - 1600 : k + 1600], 160)[::80]
    high = np.linalg.norm(np.fft.rfft(frames * np.hanning(160))[:, 25:72], axis=1)
    return high[9:-9].max() / (np.median(high) + 1.0e-7)


def continuous(voice, source, pitch, time):
    # A sweep can brighten upper harmonics without breaking the carrier.
    stem = profile(voice, pitch, time)
    raw = profile(source, pitch, time)
    if stem is None or raw is None:
        return False
    level, floor, curve, growth, noise = stem
    return bool(
        level > 0.28
        and floor > 0.32
        and curve < 0.5
        and growth < 1.5
        and noise < 0.32
        and snap(voice, time) < 3
        and raw[0] > 0.05
        and raw[1] > 0.25
        and raw[2] < 0.55
        and raw[3] < 2
    )


def pitch_motion(audio, m, t):
    """Track the fundamental and first two overtones at 5 ms intervals."""
    k = round(t * RATE)
    f = 440 * 2 ** ((m - 69) / 12)
    size = round(np.clip(10 * RATE / f, 480, 1120))
    step = RATE // 200
    h = size // 2 + step * 20
    if k < h or k + h >= len(audio):
        return None
    frames = np.lib.stride_tricks.sliding_window_view(audio[k - h : k + h], size)[
        ::step
    ] * np.hanning(size)
    harmonics = np.arange(1, 4)
    basis = np.exp(-2j * np.pi * f * np.outer(harmonics, np.arange(size)) / RATE)
    z = frames @ basis.T
    amp = abs(z)
    drift = np.angle(z[1:] * z[:-1].conj() * np.exp(-2j * np.pi * f * step * harmonics / RATE))
    hz = f + drift * RATE / (2 * np.pi * step * harmonics)
    cents = 1200 * np.log2(np.maximum(1, hz) / f)
    return cents[6:-6], amp[6:-6]


def modulated(voice, source, pitch, t):
    # A bend or vibrato moves the fundamental and its harmonics together.
    # A narrow filter sweep can alter their relative levels independently.
    stem = profile(voice, pitch, t)
    raw = profile(source, pitch, t)
    if not stem or not raw:
        return False
    level, floor, curve, growth, noise = stem
    if (
        level < 0.18
        or floor < 0.25
        or curve > 0.8
        or growth > 1.6
        or noise > 0.7
        or snap(voice, t) > 2.7
    ):
        return False
    track = pitch_motion(voice, pitch, t)
    if track is None:
        return False
    cents, amp = track
    carrier = cents[:, 0]
    if not 30 < np.ptp(carrier) < 150 or max(abs(np.diff(carrier))) > 40:
        return False
    agreement = np.median(abs(cents[:, 1:] - carrier[:, None]), axis=0)
    strength = amp.mean(0)
    if not np.any((agreement < 15) & (strength[1:] > 0.25 * strength[0])):
        return False
    # Even in a dense mix the same pitch must persist across the boundary.
    return raw[0] > 0.04 and raw[1] > 0.12 and raw[2] < 1.25 and raw[3] < 2


def impulse(audio, t):
    # A pluck can be short enough to vanish in an FFT frame. Whiten the
    # high register with a local linear predictor and look for a short burst of energy.
    k = round(t * RATE)
    x = np.asarray(audio[k - 1600 : k + 1600], dtype=np.float64)
    d = np.diff(x)
    rows = np.lib.stride_tricks.sliding_window_view(d, 13)
    context = np.concatenate((rows[:800], rows[-800:]))
    gram = context.T @ context
    coef = np.linalg.solve(gram[:-1, :-1] + np.eye(12) * (1e-5 * gram[0, 0] + 1e-12), gram[:-1, -1])
    error = rows[:, -1] - np.sum(rows[:, :-1] * coef, axis=1)
    energy = np.sqrt(np.mean(error[:3160].reshape(-1, 40) ** 2, axis=1))
    # Compare against the lead-in, not just the whole window: the
    # decay of a preceding strike must not veto a continuous note.
    lead = np.lib.stride_tricks.sliding_window_view(energy, 10)[15:44]
    scale = np.maximum(np.median(lead, axis=1), np.median(energy))
    return np.max(energy[25:54] / (scale + 1e-7))


def resets(coeff):
    # Remove the rotation caused by pitch modulation. A new pick often
    # changes the phase relation between a string and its upper partials.
    ref = coeff[:, 0]
    phase = np.angle(coeff[:, 1:]) - np.angle(ref[:, None]) * np.arange(2, coeff.shape[1] + 1)
    weights = abs(coeff)
    reliable = weights.mean(0) > 0.16 * weights.mean(0).max()
    if not reliable[0]:
        return np.zeros(coeff.shape[1] - 1, bool)
    floor = weights.min(0) / np.maximum(1e-9, weights.max(0))
    stable = (floor > 0.20) & reliable
    if not stable[0]:
        return np.zeros(coeff.shape[1] - 1, bool)
    # Only a persistent switch between two stable phase offsets is a reset.
    offsets = np.exp(1j * phase)
    before = offsets[:6].mean(0)
    after = offsets[-6:].mean(0)
    coherent = (abs(before) > 0.94) & (abs(after) > 0.94)
    deviation = abs(np.angle(before * after.conj()))
    return (deviation > 1.15) & coherent & stable[1:]


def evidence(audio, pitch, t):
    # Instantaneous phase and amplitude at the first few harmonics.
    k = round(t * RATE)
    f = 440 * 2 ** ((pitch - 69) / 12)
    h = round(np.clip(4 * RATE / f, 200, 560))
    step = RATE // 200
    half = h + step * 18
    if k < half or k + half > len(audio):
        return None
    block = audio[k - half : k + half]
    frames = np.lib.stride_tricks.sliding_window_view(block, 2 * h)[::step] * np.hanning(2 * h)
    ratios = np.arange(1, 6)
    coeff = frames @ np.exp(-2j * np.pi * f / RATE * np.outer(np.arange(2 * h), ratios))
    mag = abs(coeff)
    delta = np.angle(coeff[1:] * coeff[:-1].conj() * np.exp(-2j * np.pi * f * step / RATE * ratios))
    # Circular difference avoids wrap-around at the Nyquist limit of the phase tracker.
    jump = abs(np.angle(np.exp(1j * np.diff(delta, axis=0))))
    strength = mag.mean(0)
    level = strength / (np.median(np.max(abs(np.fft.rfft(frames)), axis=1)) + 1e-9)
    continuity = mag[5:-5].min(0) / (mag.max(0) + 1e-9)
    return level, continuity, jump[5:-5].max(0), mag, coeff[6:-6]


def pick_noise(audio, t):
    # Non-harmonic pick noise increases the quiet bins across the high
    # register. A wah sweep mainly changes the loud bins.
    k = round(t * RATE)
    frames = np.lib.stride_tricks.sliding_window_view(audio[k - 1600 : k + 1600], 192)[::40]
    high = np.abs(np.fft.rfft(frames * np.hanning(192)))[:, 24:]
    floor = np.percentile(high, 25, axis=1)
    if floor.max() < 0.001 * high.max():
        return 0.0
    background = np.lib.stride_tricks.sliding_window_view(floor, 10)[13:-24]
    scale = np.maximum(np.median(floor), np.median(background, axis=1))
    return np.max(floor[23:-23] / (scale + 1.0e-8))


def cycle_error(audio, pitch, t):
    # Predict the waveform from the preceding period. Allow local detuning
    # and a change in amplitude without treating either as a new attack.
    period = RATE / (440 * 2 ** ((pitch - 69) / 12))
    width = round(period)
    centres = round(t * RATE) + np.arange(-16, 17) * (RATE // 200)
    samples = centres[:, None] + np.arange(width) - width // 2
    delays = period * np.linspace(0.94, 1.06, 9)
    shifted = samples[:, None, :] - delays[None, :, None]
    lo = np.floor(shifted).astype(int)
    frac = shifted - lo
    previous = audio[lo] * (1 - frac) + audio[lo + 1] * frac
    now = audio[samples].astype(float)
    previous -= previous.mean(-1, keepdims=True)
    now -= now.mean(-1, keepdims=True)
    corr = (previous * now[:, None, :]).sum(-1)
    corr /= np.linalg.norm(previous, axis=-1) * np.linalg.norm(now, axis=-1)[:, None] + 1e-10
    return np.sqrt(np.maximum(0, 1 - corr.max(1)))


def attack_evidence(voice, source, pitch, t):
    """Return (protect attack, sustained partials) for the experimental mode."""
    stem = evidence(voice, pitch, t)
    mix = evidence(source, pitch, t)
    if stem is None or mix is None:
        return True, False
    peak = impulse(voice, t)
    level, floor, jump, mag, phase = stem
    raw_level, raw_floor, raw_jump, _, raw_phase = mix
    if pick_noise(voice, t) > 2.4:
        return True, False
    curve = cycle_error(voice, pitch, t)
    baseline = np.median(curve)
    peak_error = curve[9:24].max()
    # A moving filter on a very periodic tone can amplify a small
    # prediction residual. Keep the separate broadband pick veto above.
    if peak_error > 0.09 and (peak > 2.5 or (peak > 1.8 and impulse(source, t) > 1.7)):
        return True, False
    interrupted = peak_error > max(0.15, 2.6 * baseline)
    smooth = peak_error < 0.20 and peak_error < 1.8 * baseline + 0.02
    if interrupted:
        return True, False
    reset = (resets(phase) & resets(raw_phase)).any()
    if not smooth and reset:
        return True, False
    growth = (mag[5:] - mag[:-5]) / (mag.max(0) + 1.0e-9)
    # Under a moving filter compare gains with the lead-in. A slow rise
    # in upper partials alone is not an excitation of the fundamental.
    rise = ((growth > 0.46) & (level > 0.1)).sum(1) >= 2
    if not smooth and rise.any() and (peak_error > 0.5 or (growth[rise, 0] > 0.20).any() or reset):
        return True, False
    stable = (level > 0.1) & (floor > 0.19) & (jump < 0.68)
    confirmed = stable & (raw_level > 0.035) & (raw_floor > 0.16) & (raw_jump < 0.85)
    # A single overtone may belong to another instrument.
    sustained = stable.sum() >= 2 and confirmed.any() and (stable[0] or confirmed.sum() >= 2)
    if not sustained and not reset and (confirmed & (level > 0.25)).any():
        # A lone partial may also be ringing under the new note. Check the
        # observed phase against the mix and require a stable waveform.
        coherence = abs(np.mean(np.exp(1j * np.angle(phase * raw_phase.conj())), axis=0))
        sustained = (
            peak_error < 0.65
            and peak_error < 1.7 * baseline + 0.02
            and (confirmed & (level > 0.25) & (coherence > 0.92)).any()
        )
    return False, bool(sustained)


def merge_sustains(track, bars, voice, source, predictions, gaps, *, experimental=False):
    """Follow each pitch across intervening notes without crossing a pluck on its string."""
    notes = track['notes']
    counts = Counter(n['tick'] for n in notes)
    kept = []
    changes = []
    by_pitch = {}
    by_string = {}
    linked = set()
    preceding = {}
    for n in notes:
        s = n['string']
        if set(n['techniques']) - {'letRing'} and s in preceding:
            linked.add(id(preceding[s]))
        preceding[s] = n
    for n in notes:
        t = n['start']
        pitch = n['midi']
        prev = by_pitch.get(pitch)
        end = n['tick'] + n['ticks']
        same = prev and prev['string'] == n['string']
        joined = (
            same and prev['tick'] + prev['ticks'] == n['tick'] and abs(prev['end'] - t) <= 0.015
        )
        # A duplicate on another string is only redundant if already covered
        # in both the physical performance and the written rhythm.
        covered = (
            prev and not same and prev['tick'] + prev['ticks'] >= end and prev['end'] >= n['end']
        )
        if (
            not (joined or covered)
            or by_string[prev['string']] is not prev
            or n['kind'] not in ('single', 'arpeggio')
            or (
                prev['kind'] not in ('single', 'arpeggio')
                and not (covered and prev['kind'] == 'simultaneous')
            )
            or (n['kind'] == prev['kind'] == 'arpeggio' and not covered)
            or counts[n['tick']] != 1
            or n['tick'] <= prev['tick']
            or 'ridgeEnd' not in prev
            or 'ridgeEnd' not in n
            or prev['ridgeEnd'] < t + 0.09
            or abs(prev['ridgeEnd'] - n['ridgeEnd']) > 0.06
            or (covered and id(n) in linked)
            or n.get('phaseReset')
            or n.get('strokeRepeat')
            or (set(prev['techniques']) | set(n['techniques'])) - {'letRing'}
        ):
            kept.append(n)
            by_pitch[pitch] = by_string[n['string']] = n
            continue
        k = round(t * 100)
        window = gaps[max(0, k - 7) : k + 8, pitch - 21]
        vote = any(m == pitch and abs(start - t) < 0.08 for start, m, _ in predictions)
        protect, sustained = (
            attack_evidence(voice, source, pitch, t) if experimental else (False, False)
        )
        classic = (
            joined
            and prev is kept[-1]
            and counts[prev['tick']] == 1
            and prev['kind'] == n['kind'] == 'single'
        )
        if (
            protect
            or not len(window)
            or window.max() >= 0.5
            or not (
                (
                    classic
                    and (not vote or window.max() < 0.2)
                    and continuous(voice, source, pitch, t)
                )
                or modulated(voice, source, pitch, t)
                or (window.max() < 0.35 and sustained)
            )
        ):
            kept.append(n)
            by_pitch[pitch] = by_string[n['string']] = n
            continue
        if joined:
            prev.update(
                end=n['end'],
                physicalSeconds=n['end'] - prev['start'],
                ticks=end - prev['tick'],
                ridgeEnd=max(prev['ridgeEnd'], n['ridgeEnd']),
                techniques=list(n['techniques']),
            )
        changes.append((t, pitch))
    if changes:
        track['notes'] = kept
        track['bars'] = written_bars(kept, bars)
    return changes
