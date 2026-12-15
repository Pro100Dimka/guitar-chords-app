"""Sparse, synchronized stereo observations. No instrument labels from scores."""
import numpy as np

RATE = 44100
STEP = 8192
EDGES = np.array([7, 15, 24, 38, 61, 98, 157, 251])
EPS = 1e-15


def observe(x):
    """One Hann spectrum every 186 ms. Retain complex phase on both channels."""
    out = np.empty(((len(x)+STEP-1)//STEP, 643, 2), 'complex64')
    window = np.hanning(4096).astype('f')
    for j in range(0, len(out), 64):
        block = x[j*STEP:(j+64)*STEP]
        block = np.pad(block, ((0, -len(block) % STEP), (0, 0)))
        frames = block.reshape(-1, STEP, 2)[:, :4096]
        out[j:j+64] = np.fft.rfft(frames * window[None, :, None], axis=1)[:, 7:650]
    return out


def spatial(z):
    left, right = z.transpose(2, 0, 1)
    l, r = abs(left), abs(right)
    return l*l+r*r, (r-l)/(r+l+EPS), left*right.conj()/(l*r+EPS)


def scene(z):
    power, pan, phase = spatial(z)
    total = power.sum()+EPS
    # Energy distribution rather than a single average that hides hard pans.
    sides = [power[pan < -.2].sum(), power[abs(pan) <= .2].sum(), power[pan > .2].sum()]
    return dict(left_center_right=(np.array(sides)/total).tolist(),
                phase_coherence=float((power*phase.real).sum()/total))


def save_scene(path, z):
    power, _, phase = spatial(z)
    np.savez(path, rate=RATE, hop=STEP, fft=4096, first_bin=7,
             level_db=20*np.log10((abs(z[:, :, 1])+1e-9)/(abs(z[:, :, 0])+1e-9)),
             phase_rad=np.angle(phase), energy=power)


def effects(x, z):
    power, _, phase = spatial(z)
    total = power.sum(1)
    active = total > max(total.max()*.001, EPS)
    # Measure phase dispersion in decays and movement of the strongest
    # inter-channel delay. These are clues, not effect identifications.
    width = ((1-phase.real)*power).sum(1)/(2*total+EPS)
    decay = active[1:] & (total[1:] < .5*total[:-1])
    cross = phase*np.sqrt(power)
    lag = np.fft.irfft(np.pad(cross, ((0, 0), (7, 0))), n=4096, axis=1)
    lag = np.argmax(abs(np.concatenate((lag[:, -1323:], lag[:, :1324]), axis=1)), axis=1)-1323
    moving = active[1:] & active[:-1] & (abs(lag[1:]) > 88)
    change = abs(np.diff(lag))
    return dict(stereo_side_fraction=float(np.sum((x[:, 0]-x[:, 1])**2)/(2*np.sum(x*x)+EPS)),
                reverb_tail_dispersion=float(width[1:][decay].mean()) if decay.any() else None,
                chorus_moving_delay_fraction=float(np.sum(moving & (change > 2) & (change < 88))/max(1, active.sum())),
                crest_db=float(20*np.log10((abs(x).max()+EPS)/(np.sqrt(np.mean(x*x))+EPS))),
                clipped_fraction=float(np.mean(abs(x) >= .999)))


def articulation(audio, starts, size, axis, separate):
    """Revisit selected excerpts at 23 ms hops to measure pick transients."""
    attacks, densities, ratios = [], [], []
    window = np.hanning(4096).astype('f')
    for j in starts:
        x = audio[j*STEP:(j+size)*STEP]
        if len(x) < 5120:
            continue
        frames = np.lib.stride_tricks.sliding_window_view(x, 4096, axis=0)[::1024]
        z = np.fft.rfft(frames*window, axis=-1)[:, :, 7:650].transpose(0, 2, 1)
        power, pan, _ = spatial(z)
        if separate:
            power /= (1+((pan-axis)/.17)**2)**2
        mag = np.sqrt(power)
        flux = np.maximum(0, np.diff(mag, axis=0))
        ratio = flux.sum(1)/(mag[1:].sum(1)+EPS)
        strong = flux.sum(1) >= np.quantile(flux.sum(1), .85)
        attacks.extend(np.add.reduceat(flux[strong], EDGES-7, axis=1))
        ratios.extend(ratio[strong])
        densities.extend(power.sum(1)/(power.max(1)+EPS))
    if not attacks:
        return None
    bands = np.array(attacks)
    return ((bands/(bands.sum(1, keepdims=True)+EPS)).mean(0),
            float(np.median(ratios)), float(np.median(densities)))


def learn(z, mix, axes, audio):
    """Select high-purity excerpts without assuming where a solo occurs."""
    power, pan, phase = spatial(z)
    mp, orig_pan, orig_phase = spatial(mix)
    # Reward a spatial cue in the original only when the guitar actually
    # accounts for appreciable local energy. Never borrow a vocal's pan.
    agreement = np.clip(power/(mp+EPS), 0, 1) * np.clip(mp/(power+EPS), 0, 1)
    agreement *= np.exp(-((pan-orig_pan)/.22)**2)
    agreement *= np.clip((phase*orig_phase.conj()).real, 0, 1)
    weights = power*(.4+.6*agreement)
    total = power.sum(1)
    profiles, parts, activity = [], [], []
    for axis in axes:
        near = 1/(1+((pan-axis)/.17)**2)**2 if len(axes)>1 else 1.
        focus = weights*near
        energy = focus.sum(1)
        activity.append(energy)
        bands = np.sqrt(np.add.reduceat(focus, EDGES-7, axis=1))
        envelope = bands/(bands.sum(1, keepdims=True)+EPS)
        purity = energy/(total+EPS)
        # Four consecutive observations, no overlapping exemplars.
        size = min(4, len(z))
        score = np.convolve(purity*np.minimum(1, np.sqrt(energy/(.08*energy.max()+EPS))),
                            np.ones(size)/size, mode='valid')
        starts = []
        # Avoid training a whole part on one solo or one effect setting.
        spacing = max(size, min(len(z)//18, round(10*RATE/STEP)))
        for j in np.argsort(-score):
            if score[j] < .08 or len(starts) == 12:
                break
            if all(abs(j-k) >= spacing for k in starts):
                starts.append(int(j))
        idx = [j+k for j in starts for k in range(size)]
        detail = articulation(audio, starts, size, axis, len(axes)>1)
        if not idx or detail is None:
            profiles.append(np.zeros((2, 8)))
            parts.append(dict(pan=float(axis), examples=[], tone='не определён'))
            continue
        sustain = envelope[idx].mean(0)
        attack, transient, dense = detail
        profiles.append([sustain, attack])
        # Descriptive hypotheses only. Clean electric and acoustic overlap.
        brightness = float(sustain[5:].sum())
        tone = 'не определён'
        if dense > 12 and brightness > .29 and transient < .32:
            tone = 'возможен перегруз'
        elif transient > .32 and attack[5:].sum() > 1.8*brightness:
            tone = 'возможна акустическая'
        elif brightness > .35:
            tone = 'яркий устойчивый звук, тип гитары не определён'
        elif brightness < .24 and transient < .29:
            tone = 'чистое звучание, акустика или электрогитара'
        parts.append(dict(pan=float(axis), tone=tone, attack_strength=transient,
                          spectral_density=dense, sustain=sustain.tolist(), attack=attack.tolist(),
                          examples=[[round(j*STEP/RATE, 3), round(min(len(audio),(j+size)*STEP)/RATE, 3)]
                                    for j in starts]))
    shapes = np.array(profiles)
    valid = shapes.sum((1, 2)) > 0
    gains = np.ones_like(shapes)
    if valid.sum() > 1:
        gains[valid] = np.clip((shapes[valid]+.02)/(shapes[valid].mean(0)+.02), .45, 2.)
    return np.ascontiguousarray(gains, dtype='f'), parts, np.array(activity)
