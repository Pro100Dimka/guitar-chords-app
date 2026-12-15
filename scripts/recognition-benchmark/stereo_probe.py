"""Desktop parity probe. Decode once, feed the Rust mid + side ABI, and return
the extra two evidence packets used by the mobile import. No reference data.
FFmpeg is a test decoder. It does not validate the operating system codecs.
"""

import argparse
import ctypes as ct
import json
import subprocess
from pathlib import Path

import numpy as np


def channels(source):
    pcm = subprocess.check_output([
        "ffmpeg", "-nostdin", "-v", "error", "-i", str(source),
        "-t", "901", "-vn", "-ac", "2", "-ar", "16000", "-f", "s16le", "-"
    ])
    stereo = np.frombuffer(pcm, dtype="<i2").reshape(-1, 2)
    if not 16000 <= len(stereo) <= 900 * 16000:
        raise ValueError("Recording must be between one second and 15 minutes")
    left = stereo[:, 0].astype(np.int32)
    return tuple(((left + sign * stereo[:, 1].astype(np.int32)) // 2)
                 .astype("<i2").tobytes() for sign in (1, -1))


def infer(lib, mid, side=None, view="mix", route=3):
    if route not in (0, 1, 2, 3):
        raise ValueError("Unsupported native source route")
    if side is not None and len(mid) != len(side):
        raise ValueError("Mismatched channels")
    ptr = ct.c_void_p
    create = {
        "mix": lib.freetune_chords_new_route,
        "side": lib.freetune_chords_new,
        "plain": lib.freetune_chords_new,
        "filtered": lib.freetune_chords_new_filtered_side
    }[view]
    create.argtypes = [ct.c_int] if view == "mix" else []
    create.restype = ptr
    push = lib.freetune_chords_push_stereo
    push.argtypes = [ptr, ptr, ptr, ct.c_size_t]
    push.restype = ct.c_int32
    finish = lib.freetune_chords_finish
    finish.argtypes, finish.restype = [ptr], ptr
    for release in (lib.freetune_chords_free, lib.freetune_fingerprint_free):
        release.argtypes, release.restype = [ptr], None
    handle = create(route) if view == "mix" else create()
    if not handle:
        raise RuntimeError("Analyzer failed to load")
    try:
        for start in range(0, len(mid), 8192):
            block = mid[start:start + 8192]
            extra = None if side is None else side[start:start + 8192]
            if push(handle, block, extra, len(block) // 2):
                raise RuntimeError("Push failed")
        result = finish(handle)
        if not result:
            raise RuntimeError("Finish failed")
        try:
            data = json.loads(ct.string_at(result))
        finally:
            lib.freetune_fingerprint_free(result)
    finally:
        lib.freetune_chords_free(handle)
    if abs(data["duration"] - len(mid) / 32000) > 0.0005:
        raise ValueError("Clock mismatch")
    if view in ("mix", "plain"):
        return data
    keys = ["noteEvents", "noteEventsVersion", "noteEventsTruncated",
            "transients", "lowOctaveSupport"]
    return {k: data[k] for k in keys if k in data}


def analyze(library, mid, side, route=3):
    lib = ct.CDLL(str(library.resolve()))
    if np.abs(np.frombuffer(side, dtype="<i2").astype(np.int32)).max() < 0.005 * 32768:
        return infer(lib, mid, route=route)
    mix = infer(lib, mid, side, route=route)
    mix["stereoNoteEvidence"] = infer(lib, side, view="side")
    mix["filteredStereoNoteEvidence"] = infer(lib, side, view="filtered")
    return mix


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("library", type=Path)
    parser.add_argument("audio", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--route", type=int, choices=(0, 1, 2, 3), default=3,
                        help="0 original mix, 1 vocal suppression, 2 guitar mask, 3 mobile adaptive route")
    args = parser.parse_args()
    result = analyze(args.library, *channels(args.audio), route=args.route)
    with args.output.open("x") as f:
        json.dump(result, f, separators=(",", ":"))
