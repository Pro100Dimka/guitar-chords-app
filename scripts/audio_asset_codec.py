"""Pack bundled audio in JSON without changing the decoded files or PCM."""

import argparse
import base64
import binascii
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import tempfile
import zlib

import numpy as np


PREFIX = "z:"
FLAC = ("f:", "fw:")
ASSETS = Path(__file__).resolve().parents[1] / "assets"


def _wav_header(size, rate, channels):
    return struct.pack("<4sI8sIHHIIHH4sI", b"RIFF", size + 36, b"WAVEfmt ", 16, 1,
                       channels, rate, rate * channels * 2, channels * 2, 16, b"data", size)


def _unpack_flac(encoded):
    prefix, payload = encoded.split(":", 1)
    stream = base64.b64decode(payload, validate=True)
    if len(stream) < 42 or stream[:8] != b"fLaC\x00\x00\x00\x22":
        raise ValueError("Invalid FLAC STREAMINFO")
    info = int.from_bytes(stream[18:26], "big")
    rate, channels = info >> 44, ((info >> 41) & 7) + 1
    frames = info & ((1 << 36) - 1)
    if not rate or channels > 2 or ((info >> 36) & 31) != 15 or not frames:
        raise ValueError("Expected 16-bit mono or stereo FLAC")
    pcm = subprocess.run(
        ["ffmpeg", "-v", "error", "-xerror", "-f", "flac", "-i", "pipe:0",
         "-f", "s16le", "pipe:1"], input=stream, stdout=subprocess.PIPE, check=True
    ).stdout
    # FLAC's mandatory STREAMINFO block stores the original PCM checksum.
    if len(pcm) != frames * channels * 2 or hashlib.md5(pcm, usedforsecurity=False).digest() != stream[26:42]:
        raise ValueError("Invalid FLAC samples")
    return _wav_header(len(pcm), rate, channels) + pcm if prefix == "fw" else pcm


def pack_flac(encoded, rate, channels, *, wav=False):
    """Encode the mobile decoder's independent-channel, fixed-predictor subset."""
    if encoded.startswith(FLAC):
        return encoded
    source = unpack_audio(encoded) if encoded.startswith(PREFIX) else base64.b64decode(encoded, validate=True)
    pcm = source[44:] if wav else source
    if channels not in (1, 2) or rate <= 0 or not pcm or len(pcm) % (2 * channels):
        raise ValueError("Invalid PCM layout")
    if wav and source[:44] != _wav_header(len(pcm), rate, channels):
        raise ValueError("Expected canonical PCM WAV")
    # A pipe cannot seek back to fill in the frame count and PCM checksum.
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "audio.flac"
        subprocess.run(
            ["ffmpeg", "-v", "error", "-f", "s16le", "-ar", str(rate), "-ac", str(channels),
             "-i", "pipe:0", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact",
             "-c:a", "flac", "-sample_fmt", "s16", "-compression_level", "8", "-frame_size", "4096",
             "-lpc_type", "fixed", "-min_prediction_order", "0", "-max_prediction_order", "4",
             "-ch_mode", "indep", "-metadata_header_padding", "0", str(path)],
            input=pcm, check=True
        )
        stream = path.read_bytes()
    packed = ("fw:" if wav else "f:") + base64.b64encode(stream).decode("ascii")
    if unpack_audio(packed) != source:
        raise ValueError("FLAC audio differs from the original")
    return packed


def _deflate(data):
    encoder = zlib.compressobj(9, zlib.DEFLATED, -15)
    return encoder.compress(data) + encoder.flush()


def unpack_audio(encoded):
    """Return the exact original bytes for a raw or packed base64 audio value."""
    if encoded.startswith(FLAC):
        return _unpack_flac(encoded)
    if not encoded.startswith(PREFIX):
        return base64.b64decode(encoded)
    packet = zlib.decompress(base64.b64decode(encoded[len(PREFIX):]), -15)
    if packet[0] == 0:
        return packet[1:]
    mode, header_size, channels, order = packet[:4]
    if mode not in (1, 2) or channels not in (1, 2) or (mode == 2 and channels != 2):
        raise ValueError("Unknown packed audio format")
    payload = np.frombuffer(packet[4 + header_size:], np.uint8)
    lo, hi = np.split(payload, 2)
    samples = (lo.astype(np.uint16) | (hi.astype(np.uint16) << 8)).reshape(-1, channels)
    for _ in range(order):
        samples = np.cumsum(samples, axis=0, dtype=np.uint16)
    if mode == 2:
        samples[:, 1] += samples[:, 0]
    return packet[4:4 + header_size] + samples.astype("<u2", copy=False).tobytes()


def _wav_layout(data):
    if len(data) < 44 or data[8:16] != b"WAVEfmt " or data[36:40] != b"data":
        return None
    if struct.unpack_from("<I", data, 16)[0] != 16:
        return None
    kind, channels = struct.unpack_from("<HH", data, 20)
    if kind != 1 or channels not in (1, 2) or data[34:36] != b"\x10\x00":
        return None
    return 44, channels


def pack_audio(encoded, channels=None):
    if len(encoded) < 256 or encoded.startswith(FLAC):
        return encoded
    try:
        source = unpack_audio(encoded) if encoded.startswith(PREFIX) else base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error):
        return encoded
    # MP3 is already compressed. Keep it ready for the player without a
    # second inflate and base64 conversion on the mobile JS thread.
    if source.startswith(b"fLaC"):
        return encoded
    if not channels and source.startswith(b"ID3"):
        return base64.b64encode(source).decode("ascii")
    layout = (0, channels) if channels else _wav_layout(source)
    if not layout and not source.startswith((b"RIFF", b"ID3", b"fLaC", b"OggS")):
        return encoded
    best = _deflate(b"\0" + source)
    if layout and (len(source) - layout[0]) % (layout[1] * 2) == 0:
        header, channel_count = layout
        original = np.frombuffer(source, dtype="<u2", offset=header).reshape(-1, channel_count)
        for mode in (1, 2) if channel_count == 2 else (1,):
            samples = original
            if mode == 2:
                samples = original.copy()
                samples[:, 1] -= samples[:, 0]
            for order in range(5):
                split_bytes = samples.astype("<u2", copy=False).ravel().view(np.uint8)
                payload = split_bytes.reshape(-1, 2).T.tobytes()
                candidate = _deflate(bytes((mode, header, channel_count, order)) + source[:header] + payload)
                if len(candidate) < len(best):
                    best = candidate
                samples = np.diff(samples, axis=0, prepend=np.zeros((1, channel_count), np.uint16))
    packed = PREFIX + base64.b64encode(best).decode("ascii")
    if len(packed) >= len(encoded):
        return encoded
    if unpack_audio(packed) != source:
        raise ValueError("Packed audio differs from the original")
    return packed


def pack_document(value, mono_pcm=False, key=None):
    if isinstance(value, str):
        return pack_audio(value, channels=1 if mono_pcm or key == "pcm" else None)
    if isinstance(value, list):
        return [pack_document(item, mono_pcm, key) for item in value]
    if isinstance(value, dict):
        return {name: pack_document(item, mono_pcm, name) for name, item in value.items()}
    return value


def pack_flac_document(path, value):
    if path.parent.name == "bass":
        return [pack_flac(sample, 48000, 2) for sample in value]
    if path.name == "yamaha-kit-hits.json":
        cymbals = {"hat", "hatOpen", "cymbal", "ride"}
        return {key: pack_flac(sample, 48000 if key in cymbals else 22050, 1)
                for key, sample in value.items()}
    if path.parent.name == "guitar-live-strokes":
        return {key: pack_flac(sample, 22050, 1, wav=True) for key, sample in value.items()}
    raise ValueError(f"Unknown FLAC asset layout: {path}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--flac", action="store_true", help="Convert bass, Yamaha kit and live guitar strokes")
    parser.add_argument("assets", type=Path, nargs="*")
    args = parser.parse_args()
    if args.flac:
        allowed = sorted((ASSETS / "bass").glob("*.json")) + [ASSETS / "metronome/yamaha-kit-hits.json"]
        allowed.extend(sorted((ASSETS / "guitar-live-strokes").glob("*.json")))
        args.assets = [path.resolve() for path in args.assets] or allowed
        if not set(args.assets).issubset(allowed):
            parser.error("Only bass, Yamaha kit and live guitar strokes support --flac")
    elif not args.assets:
        parser.error("Provide asset paths or --flac")
    old_total = new_total = changed = 0
    for path in args.assets:
        source = path.read_bytes()
        value = json.loads(source)
        packed = (pack_flac_document(path, value) if args.flac else
                  pack_document(value, mono_pcm=path.name == "yamaha-kit-hits.json"))
        old_total += len(source)
        if packed == value:
            new_total += len(source)
            continue
        output = (json.dumps(packed, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        if len(output) >= len(source):
            new_total += len(source)
            continue
        path.write_bytes(output)
        new_total += len(output)
        changed += 1
    print(f"{changed} files packed, {old_total:,} -> {new_total:,} bytes")


if __name__ == "__main__":
    main()
