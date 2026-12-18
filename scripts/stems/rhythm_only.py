"""Desktop rhythm workspace. Reuse stem extraction, never load a score or pitch model."""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile
import time

import numpy as np

from observations import RATE

HOP = RATE // 200


def pulse(logits):
    """Local beat intervals from the mix. No assumption about bar length."""
    if len(logits) < 100:
        return np.empty(0)
    beat = 1 / (1 + np.exp(-np.clip(logits[:, 0], -30, 30)))
    if np.ptp(beat) < .1:
        return np.empty(0)
    centers = np.arange(0, len(beat), 100)
    periods = np.arange(15, 51)
    change = np.minimum(2., 10 * np.log2(periods[:, None] / periods)**2)
    prior = .25 * np.log2(periods / 26)**2
    values = -prior
    steps = []
    for center in centers:
        x = beat[max(0, center-250):center+250]
        x = (x-x.mean()) * np.hanning(len(x))
        corr = np.correlate(x, x, mode='full')[len(x)-1:]
        corr /= max(corr[0], 1e-8)
        cost = values[:, None] - change
        steps.append(cost.argmax(0))
        values = cost.max(0) + corr[periods] + .4*corr[2*periods] - prior
    best = values.argmax()
    path = []
    for step in reversed(steps):
        path.append(periods[best])
        best = step[best]
    local = np.interp(np.arange(len(beat)), centers, path[::-1])
    # Find a continuous beat path across weak or missing accents.
    total = np.zeros(len(beat))
    prev = np.full(len(beat), -1)
    gaps = np.arange(10, 65)
    for j, value in enumerate(beat):
        valid = gaps[gaps <= j]
        if len(valid):
            scores = total[j-valid] - 24*np.log(valid/local[j])**2
            k = scores.argmax()
            if scores[k] > 0 or j >= local[j]:
                prev[j] = j-valid[k]
                total[j] = scores[k]
        total[j] += value + .04
    j = len(beat)-round(local[-1])
    j += total[j:].argmax()
    ticks = []
    while j >= 0:
        ticks.append(j/50)
        j = prev[j]
    return np.asarray(ticks[::-1])


def novelty(audio):
    """Measure fresh energy against the preceding sound in each stereo channel."""
    windows = np.lib.stride_tricks.sliding_window_view(
        np.pad(audio, ((256, 256), (0, 0))), 512, axis=0)[::HOP]
    rise = np.zeros((len(windows), 3))
    window = np.hanning(512).astype('f')
    for a in range(0, len(windows), 512):
        b = min(len(windows), a+512)
        block = windows[max(0, a-10):b]
        z = np.fft.rfft(block*window, axis=-1)[:, :, 2:194]
        # A new centre or side attack can be masked by a sustained chord
        # in both L and R. Compare the complex channels before taking magnitude.
        spatial = np.log1p(5*abs(np.stack((z[:, 0]+z[:, 1], z[:, 0]-z[:, 1]), axis=1)))
        spectra = np.concatenate((abs(z), spatial), axis=1)
        if not a:
            spectra = np.pad(spectra, ((10, 0), (0, 0), (0, 0)))
        # Local frequency tolerance prevents a moving partial from retriggering.
        old = np.maximum(spectra[:-10], spectra[5:-5])
        old = np.maximum.reduce([old[:, :, :-2], old[:, :, 1:-1], old[:, :, 2:]])
        fresh = np.maximum(0., spectra[10:, :, 1:-1]-old)
        rise[a:b, 0] = np.sqrt(fresh[:, :2]).sum(axis=(1, 2))
        rise[a:b, 1:] = np.linalg.norm(fresh[:, 2:], axis=2)
    return np.stack([np.convolve(channel, [1, 3, 4, 3, 1], 'same') / 12
                     for channel in rise.T], axis=1)


def attacks(audio, ticks):
    if len(audio) < 512:
        return []
    curve = novelty(audio)
    power = np.r_[0., np.cumsum((audio**2).mean(axis=1), dtype=float)]
    at = np.minimum(np.arange(len(curve))*HOP, len(audio))
    before = (power[at]-power[np.maximum(at-800, 0)])/800
    after = (power[np.minimum(at+800, len(audio))]-power[at])/800
    reference = max(np.percentile(after, 98), .05*after.max())
    if reference < 1e-10:
        return []
    gain = np.maximum(0., after-before)/(after+.04*reference)
    level = np.sqrt(after/reference)
    # Estimate the noise floor locally, while keeping real dynamics for playback.
    floor = np.stack([np.convolve(np.pad(channel, 20), np.ones(41)/41, 'valid')
                      for channel in curve.T], axis=1)
    fresh = np.maximum(0., curve-floor)
    centers = np.arange(0, len(curve), 100)
    scales = np.array([np.percentile(fresh[max(0,j-300):j+301], 97, axis=0) for j in centers])
    local = np.stack([np.interp(np.arange(len(curve)), centers, s) for s in scales.T], axis=1)
    contrast = fresh/(local+.2*np.percentile(fresh, 98, axis=0)+1e-8)
    spatial = .65*contrast[:, 1:].max(axis=1) + .35*contrast[:, 1:].min(axis=1)
    evidence = np.maximum(contrast[:, 0], spatial) + .48*gain*np.minimum(level, 1.)
    peaks = np.flatnonzero((evidence[1:-1] > evidence[:-2]) &
                           (evidence[1:-1] >= evidence[2:])) + 1
    strength = evidence[peaks].copy()
    # Corroboration across both representations helps repeated attacks
    # without a large increase in total level. Cap the bonus on loud peaks.
    agreement = np.minimum(contrast[peaks, 0], spatial[peaks])
    strength += .35*np.minimum(agreement, .5)
    if len(ticks) >= 2:
        times = peaks/200
        beat = np.interp(times, ticks, np.arange(len(ticks)))
        duration = np.interp(times, ticks[:-1], np.diff(ticks))
        # Evaluate binary and ternary subdivisions independently per phrase.
        def support(n):
            delta = (beat-np.rint(n*beat)/n)*duration
            return np.exp(-.5*(delta/.024)**2)
        binary, ternary = support(4), support(3)
        votes = np.r_[0., np.cumsum((ternary-binary)*np.minimum(strength, 1))]
        choice = votes[times.searchsorted(times+3)]-votes[times.searchsorted(times-3)]
        fit = np.where(choice > 0, ternary, binary)
        strength += .18*fit*((times >= ticks[0]) & (times <= ticks[-1]))
    # Group one sweep over several strings. A silent grid point never produces a hit.
    occupied = np.zeros(len(curve), dtype=bool)
    hits = []
    for i in np.argsort(-strength):
        j = peaks[i]
        if strength[i] < .68:
            break
        if occupied[j] or level[j] < .055:
            continue
        occupied[max(0, j-14):j+15] = True
        hits.append((float(j/200), float(min(1., level[j]**.7))))
    return sorted(hits)


def preview(guitar, folder, events, samples):
    taps = np.zeros(samples, dtype='f')
    t = np.arange(round(.07*RATE))/RATE
    sound = (.65*np.sin(2*np.pi*330*t) + .3*np.sin(2*np.pi*790*t))*np.exp(-70*t)
    for when, gain in events:
        j = round(when*RATE)
        segment = taps[j:j+len(t)]
        segment += gain*sound[:len(segment)]
    subprocess.run(['ffmpeg', '-v', 'error', '-n', '-f', 'f32le', '-ac', '1',
                    '-ar', str(RATE), '-i', '-', '-i', str(guitar),
                    '-filter_complex', '[0:a]asplit=2[t][p];[p]volume=4dB[louder];'
                    '[1:a][louder]amix=inputs=2:duration=first:normalize=0,alimiter=level=false:latency=1[m]',
                    '-map', '[t]', '-ar', '44100', '-b:a', '128k', str(folder/'Ритм.mp3'),
                    '-map', '[m]', '-b:a', '192k', str(folder/'Гитары и ритм.mp3')],
                   input=taps.tobytes(), check=True)


def run(song, output):
    import separate
    started = time.monotonic()
    output.parent.mkdir(parents=True, exist_ok=True)
    if output.exists():
        raise FileExistsError(output)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        stems = Path(tmp)/'stems'
        stems.mkdir()
        print('Разделение инструментов…', flush=True)
        separate.export(separate.decode(song), stems, diagnostics=False, single_bus=True,
                        guitar_types=True)
        result = Path(tmp)/'result'
        separate.compact_tracks(stems, result)
        guitar = result/'Гитары.wav'
        if not guitar.exists():
            raise ValueError('Не обнаружена гитара')
        worker = Path(__file__).resolve().parents[1]/'recognition-benchmark'/'mix_guitar_rhythm.py'
        python = os.environ.get('FREETUNE_TORCH_PYTHON')
        command = [python] if python else ['py', '-3.14']
        for track in (guitar, result/'Электрогитара.wav'):
            print('Пульс и удары по', track.name, flush=True)
            preview_folder = result/track.stem
            preview_folder.mkdir()
            subprocess.run([*command, '-B', worker, track, preview_folder, '--preview'],
                           check=True, timeout=115)
        result.rename(output)
    print(output, round(time.monotonic()-started, 1), 'с')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('song', type=Path, nargs='?')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    if not args.song:
        from tkinter.filedialog import askopenfilename
        selected = askopenfilename(title='Выбери песню')
        if not selected:
            raise SystemExit
        args.song = Path(selected)
    source = args.song.resolve(strict=True)
    dest = args.output or source.with_name(source.stem+' — ритм')
    if not args.output:
        number = 1
        while dest.exists():
            number += 1
            dest = source.with_name(f'{source.stem} — ритм ({number})')
    run(source, dest)
    if not args.output and os.name == 'nt':
        os.startfile(dest)
