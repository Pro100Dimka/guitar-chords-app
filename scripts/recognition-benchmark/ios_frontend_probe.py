"""Desktop replica of OfflineChordAnalysis.swift PCM preparation, not AVFoundation.

Unlike stereo_probe.py this decodes at the file's original rate, applies the
Swift high-pass / preferred-channel views before resampling, and uses the same
257-phase Blackman-sinc conversion and Int16 rounding. FFmpeg remains the
decoder: device equivalence must be measured against an actual native capture.
No musical reference or expected tempo is accepted by inference.
"""
import argparse
import ctypes
import hashlib
import json
import math
from pathlib import Path
import subprocess

import numpy as np
from scipy.signal import lfilter, upfirdn

from stereo_probe import infer


def lowpass(samples, hz, rate):
    alpha = 1 - math.exp(-2 * math.pi * hz / rate)
    return lfilter([alpha], [1, -(1 - alpha)], samples, axis=0)


def bandpass(samples, lo, hi, rate):
    return lowpass(samples - lowpass(samples, lo, rate), hi, rate)


def preferred_channel(samples, rate):
    if samples.shape[1] != 2 or len(samples) < rate * 25:
        return None
    selected = None
    agreements = 0
    for probe in range(5):
        start = len(samples) * probe // 5
        segment = samples[start:start + int(rate * 4)].astype(np.float64)
        band = bandpass(segment, 125, 500, rate)
        energy = np.sum(band * band, axis=0)
        ratio = (energy[1] + 1e-6) / (energy[0] + 1e-6)
        if probe == 0:
            selected = 1 if ratio >= 1.7 else 0 if ratio <= 1 / 1.7 else None
            if selected is None:
                return None
        if (selected == 1 and ratio >= 1.32) or (selected == 0 and ratio <= 1 / 1.32):
            agreements += 1
    return selected if agreements >= 3 else None


def pcm16(samples, rate):
    """The Swift stream's finite-support kernel, zero-padded at both edges."""
    if rate == 16000:
        values = samples
    else:
        radius = math.ceil(48 * max(1, rate / 16000))
        taps = 2 * radius
        cutoff = .94 * min(1, 16000 / rate)
        kernels = []
        for phase in range(257):
            weights = []
            for tap in range(taps):
                distance = tap - radius + 1 - phase / 256
                if abs(distance) >= radius:
                    weight = 0.
                else:
                    angle = math.pi * distance / radius
                    window = .42 + .5 * math.cos(angle) + .08 * math.cos(2 * angle)
                    sinc = cutoff if distance == 0 else math.sin(math.pi * cutoff * distance) / (math.pi * distance)
                    weight = sinc * window
                weights.append(weight)
            total = sum(weights)
            kernels.append([weight / total for weight in weights])
        kernels = np.asarray(kernels)
        count = int(len(samples) * 16000 / rate)
        divisor = math.gcd(int(rate), 16000)
        up, down = 16000 // divisor, int(rate) // divisor
        if rate == int(rate) and up <= 512:
            # The same interpolated weights can be evaluated as a rational
            # polyphase filter, without allocating one large tap matrix per
            # output block. Zero-prefix the filter to put its centre exactly
            # on an output sample; remove that computational delay afterward.
            phases = np.arange(up, dtype=np.float64) * 256 / up
            lower = phases.astype(np.int64)
            weights = kernels[lower] + (kernels[lower + 1] - kernels[lower]) * (phases - lower)[:, None]
            coefficients = weights[:, ::-1].T.reshape(-1)
            centre = radius * up
            padding = (-centre) % down
            delayed = upfirdn(np.pad(coefficients, (padding, 0)), samples, up=up, down=down)
            delay = (centre + padding) // down
            values = delayed[delay:delay + count]
            return np.clip(np.copysign(np.floor(np.abs(values) + .5), values), -32768, 32767).astype('<i2').tobytes()
        values = np.empty(count)
        offsets = np.arange(taps) - radius + 1
        for start in range(0, count, 4096):
            stop = min(start + 4096, count)
            positions = np.arange(start, stop, dtype=np.float64) * rate / 16000
            centres = positions.astype(np.int64)
            phases = (positions - centres) * 256
            lower = phases.astype(np.int64)
            blend = phases - lower
            weights = kernels[lower] + (kernels[lower + 1] - kernels[lower]) * blend[:, None]
            indices = centres[:, None] + offsets
            valid = (indices >= 0) & (indices < len(samples))
            observed = samples[np.clip(indices, 0, len(samples) - 1)]
            # Preserve full-kernel normalization at a cropped recording edge.
            values[start:stop] = np.sum(observed * weights * valid, axis=1)
    # Swift .rounded() uses nearest, with ties away from zero.
    return np.clip(np.copysign(np.floor(np.abs(values) + .5), values), -32768, 32767).astype('<i2').tobytes()


def decode(audio):
    info = json.loads(subprocess.check_output([
        'ffprobe', '-v', 'error', '-select_streams', 'a:0', '-show_entries',
        'stream=sample_rate,channels', '-of', 'json', str(audio)
    ]))['streams'][0]
    rate, channels = int(info['sample_rate']), int(info['channels'])
    if not 8000 <= rate <= 384000 or not 1 <= channels <= 32:
        raise ValueError('Unsupported source format')
    data = subprocess.check_output([
        'ffmpeg', '-nostdin', '-v', 'error', '-i', str(audio), '-t', '901',
        '-vn', '-f', 'f32le', '-acodec', 'pcm_f32le', '-'
    ])
    samples = np.frombuffer(data, dtype='<f4').reshape(-1, channels)
    if not rate <= len(samples) <= 900 * rate or not np.isfinite(samples).all():
        raise ValueError('Need 1–900 seconds of finite audio')
    return samples, rate


def analyze(library, audio):
    samples, rate = decode(audio)
    panned = preferred_channel(samples, rate)
    # Promote before arithmetic, as Swift converts each Float sample to Double.
    mid = pcm16(np.mean(samples, axis=1, dtype=np.float64) * 32768, rate)
    lib = ctypes.CDLL(str(library.resolve()))
    metadata = {'version': 1, 'decoder': 'FFmpeg float32 at original rate',
                'source_rate': rate, 'source_channels': samples.shape[1],
                'source_frames': len(samples), 'output_frames': len(mid) // 2,
                'preferred_channel': panned, 'mobile_decoder_parity': False}
    if samples.shape[1] != 2:
        return infer(lib, mid), metadata
    side = (samples[:, 0].astype(np.float64) - samples[:, 1].astype(np.float64)) * .5
    spatial = pcm16(side * 32768, rate)
    result = infer(lib, mid, spatial)
    high_side = side - lowpass(side, 140, rate)
    if np.max(np.abs(high_side)) < .005:
        return result, metadata
    side_pcm = pcm16(high_side * 32768, rate)
    # Same view names/fields as the Swift bridge. The optional raw research
    # heads stay in the main packet; these auxiliary packets are observations.
    keys = ['noteEvents', 'noteEventsVersion', 'noteEventsTruncated', 'transients', 'lowOctaveSupport']
    evidence = infer(lib, side_pcm, view='plain')
    result['stereoNoteEvidence'] = {key: evidence[key] for key in keys if key in evidence}
    if panned is None:
        filtered = infer(lib, side_pcm, view='filtered')
        name = 'filteredStereoNoteEvidence'
    else:
        signal = bandpass(samples[:, panned].astype(np.float64), 125, 4300, rate)
        filtered = infer(lib, pcm16(signal * 32768, rate), view='plain')
        name = 'pannedChannelNoteEvidence'
    result[name] = {key: filtered[key] for key in keys if key in filtered}
    return result, metadata


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('library', type=Path)
    parser.add_argument('audio', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    if args.output.exists():
        parser.error('Output already exists; preserve frozen captures')
    result, metadata = analyze(args.library, args.audio)
    swift = Path(__file__).resolve().parents[2] / 'ios/OfflineChordAnalysis.swift'
    metadata.update({
        'swift_source_sha256': hashlib.sha256(swift.read_bytes()).hexdigest(),
        'audio_sha256': hashlib.sha256(args.audio.read_bytes()).hexdigest(),
        'library_sha256': hashlib.sha256(args.library.read_bytes()).hexdigest(),
    })
    args.output.write_text(json.dumps(result), encoding='utf-8')
    args.output.with_suffix('.frontend.json').write_text(json.dumps(metadata, indent=2), encoding='utf-8')
    print(json.dumps(metadata))


if __name__ == '__main__':
    main()
