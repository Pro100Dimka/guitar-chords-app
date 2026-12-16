"""Cross-validated weighted prediction of late stereo reflections."""
import numpy as np
from cleanup import inverse_fft, ordered_blocks, overlap_frames, windowed_fft

N = 2048
HOP = 512
BINS = 360
WINDOW = np.hanning(N+1)[:-1].astype('f')
EPS = 1e-12


def stereo_sum(values):
    return values[:, :, 0]+values[:, :, 1]


def ringing(v, power):
    """A decaying sinusoid still advances in phase by a stable amount."""
    # Compare consecutive complex phase increments, independent of level
    # and pan. Require both temporal neighbors, avoiding padding wraparound.
    delta = stereo_sum(v[:, 1:]*v[:, :-1].conj())
    consistency = (delta[:, 1:]*delta[:, :-1].conj()).real
    norm = power[:, 1:-1]*np.sqrt(power[:, 2:]*power[:, :-2])
    stable = np.zeros_like(power, dtype=bool)
    stable[:, 1:-1] = ((consistency > .97*norm) & (power[:, 2:] > .5*power[:, :-2])
                       & (power[:, :-2] > .5*power[:, 2:]))
    # A reflection can have stable phase for several hops as well.
    # Protect sustained runs (~150 ms), not just a single matching frame.
    held = np.zeros_like(stable)
    # Share the 8-frame run between the 13- and 9-frame tests.
    pair = stable[:, 1:] & stable[:, :-1]
    four = pair[:, 2:] & pair[:, :-2]
    eight = four[:, 4:] & four[:, :-4]
    held[:, 12:] = eight[:, :-5] & four[:, 8:-1] & stable[:, 12:]
    # Confirm a ringing partial even when its onset was masked. Looking
    # ahead avoids waiting another full window before protecting its body.
    steady = eight[:, :-1] & stable[:, 8:]
    held[:, 4:-4] |= steady
    return held


def fit(v, power, test=False):
    # Complex two-channel predictor. Skip the direct sound and early
    # reflections, then use six frames spanning 35 to 93 ms in the past.
    past = np.empty((*v.shape[:2], 12), v.dtype)
    past[:, :8] = 0
    for j, lag in enumerate(range(3, 9)):
        past[:, 8:, 2*j:2*j+2] = v[:, 8-lag:v.shape[1]-lag]
    stop = v.shape[1]//2 if test else v.shape[1]
    floor = .002*power.mean(1, keepdims=True)
    residual = power
    adj = np.empty_like(past[:, :stop])
    for iteration in range(1 if test else 2):
        inv = 1/(residual+floor+EPS)
        np.conjugate(past[:, :stop], out=adj)
        adj *= inv[:, :stop, None]
        left = adj.transpose(0, 2, 1)
        cov = left@past[:, :stop]
        strength = np.trace(cov, axis1=1, axis2=2).real*.02+1e-5
        cov += np.eye(cov.shape[-1], dtype='f')*strength[:, None, None]
        try:
            coeff = np.linalg.solve(cov, left@v[:, :stop])
        except np.linalg.LinAlgError:
            return None
        prediction = past@coeff
        if not test and iteration == 0:
            residual = stereo_sum(abs(v-prediction)**2)
    if test:
        # No shared frames at the train/test boundary. A ringing note
        # alone should not qualify an entire passage as reverberant.
        held = slice(stop+12, None)
        residual = v[:, held]-prediction[:, held]
        improvement = (power[:, held]-stereo_sum(abs(residual)**2))*inv[:, held]
        return float(np.mean(improvement.mean(1) > .03))
    return prediction


def suppress(x, report):
    frames = np.lib.stride_tricks.sliding_window_view(x, N, axis=0)[::HOP]
    result = x
    used = 0
    scores = []
    # Each segment includes context. Crossfade predictions, never the
    # underlying recording. No recursive filtering at a segment boundary.
    step, overlap = 960, 64

    def process(start):
        block = frames[start:start+step+overlap]
        z = windowed_fft(block, WINDOW)
        # The admission test uses only every fourth band. Do not transpose
        # or compute the full power matrix until a prediction is needed.
        probe = np.ascontiguousarray(z[:, :, 4:BINS:4].transpose(2, 0, 1))
        score = fit(probe, stereo_sum(abs(probe)**2), test=True)
        if score is None or score < .25:
            return start, score, None
        del probe
        v = np.ascontiguousarray(z[:, :, :BINS].transpose(2, 0, 1))
        power = stereo_sum(abs(v)**2)
        # Frequencies are independent in the predictor. Tile the large
        # lag and covariance buffers to keep parallel workers cache-local.
        pred = np.empty_like(v)
        for first in range(0, len(v), 30):
            band = slice(first, first+30)
            estimate = fit(v[band], power[band])
            if estimate is None:
                return start, score, None
            pred[band] = estimate
        # Bound both channels together. Complex prediction allows reflection
        # removal even where the reflection partially cancels direct sound.
        strength = min(.8, 1.6*(score-.2))
        limit = np.minimum(1, np.sqrt((power+EPS)/(stereo_sum(abs(pred)**2)+EPS)))
        loss = limit*strength
        # Local protection even for quiet attacks below another ringing string.
        prior = np.roll(power, 2, axis=1)
        onset = power > 1.7*prior
        loss[onset | np.roll(onset, 1, axis=1) | np.roll(onset, 2, axis=1)] = 0
        loss[:, :8] = 0
        loss[1:-1] = .25*loss[:-2]+.5*loss[1:-1]+.25*loss[2:]
        held = ringing(v, power)
        loss[onset | held] = 0
        # Estimate late energy relative to the same band's recent power,
        # without treating a short cancellation notch as a release.
        smooth = power.copy()
        smooth[1:-1] += .5*(power[:-2]+power[2:])
        past = np.maximum.reduce([np.roll(smooth, k, axis=1) for k in (6, 10, 14)])
        current = np.maximum(smooth, np.roll(smooth, -2, axis=1))
        falling = np.clip(1-10*(current+EPS)/(past+EPS), 0, 1)
        falling[:, :14] = falling[:, -2:] = 0
        removed = pred*np.minimum(loss, limit)[:, :, None]
        # Subdue residual energy during a confirmed decay independently
        # of the sign of the predicted reflection.
        removed += (v-removed)*(.48*falling)[:, :, None]
        removed[onset | held] = 0
        if start:
            removed[:, :overlap] *= np.linspace(0, 1, overlap, dtype='f')[None, :, None]
        if start+len(block) < len(frames):
            removed[:, -overlap:] *= np.linspace(1, 0, overlap, dtype='f')[None, :, None]
        if not np.isfinite(removed).all():
            return start, score, None
        z[:, :, :BINS] = removed.transpose(1, 2, 0)
        z[:, :, BINS:] = 0
        removed = inverse_fft(z)*WINDOW/1.5
        return start, score, removed

    starts = range(0, len(frames)-255, step)
    for start, score, removed in ordered_blocks(process, starts, workers=4):
        scores.append(score)
        if removed is None:
            continue
        if result is x:
            result = x.copy()
        overlap_frames(result, removed.transpose(0, 2, 1), start*HOP, HOP)
        used += 1
    report['reflections'] = dict(scores=scores, filtered=used)
    return result
