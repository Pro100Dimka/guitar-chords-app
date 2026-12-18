"""Local, opt-in review of an already separated stereo guitar response."""

from pathlib import Path

import numpy as np
from fretboard import RATE
from joint_roles import collect
from observations import pcm
from stereo_roles import detect_windows, response_grid
from three_way import fuse, peaks

WEIGHTS = Path(__file__).resolve().parents[2] / '.local-models' / 'duo'


def fading_entry(pitch, votes, onset, before, after):
    """A stereo change can mark the decay of a chord before the first pick."""
    if before <= after or votes[:, 2].any() or onset.max() >= 0.25:
        return False
    shared, alternate, _, backing = votes[pitch]
    return bool(backing or not (shared or alternate))


def review(score, stereo, guitar, lead, shared, alternate, solo, backing):
    if len(score['tracks']) != 2 or not score.get('clock'):
        return
    sources = [shared, alternate, solo, backing]
    times, ticks = response_grid(score)
    groups = detect_windows(stereo, times)
    if not groups:
        return
    votes = collect(sources, times)
    entries = {}
    half = round(0.07 * RATE)
    for start, stop in groups:
        center = round(times[start] * RATE)
        if center < half or center + half > len(lead) or stop - start < 2:
            continue
        before, after = np.mean(lead[center - half : center + half].reshape(2, -1) ** 2, axis=1)
        entries[ticks[start]] = (votes[start], peaks(solo, [times[start]])[0], before, after)

    fuse(score, stereo, lead, [shared, backing, solo], extra=(alternate, guitar))
    track = score['tracks'][1]
    kept = [
        n
        for n in track['notes']
        if n['tick'] not in entries or not fading_entry(n['midi'], *entries[n['tick']])
    ]
    if kept and len(kept) < len(track['notes']):
        from notation import written_bars
        from playing_position import arrange
        from score import validate

        bars = score['clock']['bars']
        track['notes'] = kept
        arrange(track, [bar['tick'] for bar in bars])
        track['bars'] = written_bars(kept, bars)
        validate(score)


def separate(song, tmp, score, stereo, predictions, gaps, model, onset, device):
    from gtp_predict import predict
    from guitar_roformer import separate as extract

    print('Проверяю высоту нот второй гитары по исходному миксу…', flush=True)
    base, melody = tmp / 'guitar.wav', tmp / 'lead.wav'
    extract(song, base, 'guitar', WEIGHTS / 'guitar')
    extract(base, melody, 'lead', WEIGHTS / 'lead')

    def aligned(path):
        signal = pcm(path, keep_stereo=True)[1]
        delta = len(stereo) - len(signal)
        if abs(delta) > 2:
            raise ValueError('Несовпадение длины гитарной дорожки и микса')
        return np.pad(signal, ((0, delta), (0, 0))) if delta > 0 else signal[: len(stereo)]

    guitar, lead = aligned(base), aligned(melody)

    def observe(signal):
        audio = signal.mean(1)
        if np.mean(audio**2) < 0.2 * np.mean(signal**2):
            audio = signal[:, np.argmax((signal**2).sum(0))].copy()
        pred = predict(model, audio, device, float('inf'))
        return {'pred': np.asarray(pred).reshape(-1, 3), 'gaps': onset(audio)}

    shared = {'pred': np.asarray(predictions).reshape(-1, 3), 'gaps': gaps}
    solo = observe(lead)
    backing = observe(guitar - lead)
    review(score, stereo, guitar, lead, shared, observe(guitar), solo, backing)
