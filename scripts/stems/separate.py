"""PC adapter. FFmpeg supplies stereo PCM. ONNX Runtime runs the shared graph."""
import argparse
import ctypes as ct
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import urllib.request
import wave

import numpy as np
import onnxruntime as ort

MODEL = "https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/49df9b6989cf2150840ea65b0bef77a2e471b678/htdemucs_6s_fp16weights.onnx"
SHA = "7ce55792e2231c93fbf92de95f5fd5b3a5e6c89f7db690dfd693e8f1dce56869"
ROOT = Path(__file__).resolve().parent
CACHE = Path.home() / ".cache/freetune-stems"
N = 343980
RATE = 44100
LABELS = ["Ударные", "Бас", "Прочие звуки", "Вокал", "Гитары", "Фортепиано"]


def session():
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / "six.onnx"
    if not path.exists():
        with tempfile.TemporaryDirectory(dir=CACHE) as temp:
            part = Path(temp) / "model"
            urllib.request.urlretrieve(MODEL, part)
            if hashlib.sha256(part.read_bytes()).hexdigest() != SHA:
                raise ValueError("Invalid model download")
            part.replace(path)
    if hashlib.sha256(path.read_bytes()).hexdigest() != SHA:
        raise ValueError(f"Invalid model: {path}")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    return ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])


def decode(source):
    data = subprocess.check_output(["ffmpeg", "-nostdin", "-v", "error", "-i", str(source),
                                    "-map", "0:a:0", "-ac", "2", "-ar", str(RATE),
                                    "-f", "f32le", "-"])
    if not data:
        raise ValueError("Empty input")
    return np.frombuffer(data, "<f4").reshape(-1, 2)


def windows(x, stride):
    net = session()
    for start in range(0, len(x), stride):
        stop = min(len(x), start + N)
        chunk = np.zeros((1, 2, N), np.float32)
        chunk[0, :, :stop-start] = x[start:stop].T
        y = net.run(["stems"], {"mix": chunk})[0]
        if y.shape != (1, 6, 2, N) or not np.isfinite(y).all():
            raise ValueError("Invalid model output")
        yield start, y
        print(f"{stop / len(x):.0%}", flush=True)
        if stop == len(x):
            break



def library():
    src = ROOT / "core.rs"
    CACHE.mkdir(exist_ok=True, parents=True)
    dll = CACHE / ("renderer-" + hashlib.sha256(src.read_bytes() + (ROOT / "guitars.rs").read_bytes()).hexdigest()[:16] +
                   (".dll" if os.name == "nt" else ".so"))
    if not dll.exists():
        compiler = shutil.which("rustc")
        if not compiler:
            compiler = Path(os.getenv("RUSTUP_HOME", Path.home() / ".rustup")) / "toolchains/stable-x86_64-pc-windows-msvc/bin/rustc.exe"
        subprocess.run([str(compiler), "--edition=2021", "--crate-type", "cdylib",
                        "-O", str(src), "-o", str(dll)], check=True)
    lib = ct.CDLL(str(dll))
    ptr = ct.c_void_p
    lib.stems_new.restype = ptr
    lib.stems_stride.restype = ct.c_size_t
    lib.stems_render.argtypes = [ptr, ptr, ptr, ct.c_size_t, ct.c_uint8, ptr]
    lib.stems_render.restype = ct.c_size_t
    lib.stems_active.argtypes = [ptr]
    lib.stems_active.restype = ct.c_uint32
    lib.stems_free.argtypes = [ptr]
    return lib


def export(x, folder, blocks=windows, keep_all=False):
    from contextlib import ExitStack
    lib = library()
    stride = lib.stems_stride()
    state = lib.stems_new()
    output = np.empty((6, N, 2), np.float32)
    if x.dtype != np.float32 or not x.flags.c_contiguous or x.shape != (len(x), 2):
        raise ValueError("Expected interleaved float32 stereo")
    from profiles import observe
    panorama = observe(x)
    with ExitStack() as stack:
        stack.callback(lib.stems_free, state)
        writers = []
        for label in LABELS:
            w = stack.enter_context(wave.open(str(folder / (label + ".wav")), "wb"))
            w.setparams((2, 3, RATE, 0, "NONE", "NONE"))
            writers.append(w)
        written = 0
        for start, y in blocks(x, stride):
            if start != written or y.shape != (1, 6, 2, N) or y.dtype != np.float32:
                raise ValueError("Bad stem block")
            y = np.ascontiguousarray(y)
            valid = min(N, len(x)-start)
            last = start + valid == len(x)
            mix = x[start:start+valid]
            count = lib.stems_render(state, mix.ctypes.data, y.ctypes.data, valid, last, output.ctypes.data)
            if count != (valid if last else stride):
                raise ValueError("Renderer length error")
            for w, stem in zip(writers, output, strict=True):
                pcm = np.clip(np.rint(stem[:count]*8388608), -8388608, 8388607).astype("<i4")
                w.writeframesraw(pcm.view("u1").reshape(-1, 4)[:, :3].tobytes())
            written += count
        if written != len(x):
            raise ValueError("Incomplete audio")
        active = lib.stems_active(state)
    for i, label in enumerate(LABELS):
        if not active & (1 << i) and not keep_all:
            # Only private temporary outputs created by this invocation.
            (folder / (label + ".wav")).unlink()
    if not active and not keep_all:
        raise ValueError("Не обнаружено активных дорожек")
    refine(lib, x, panorama, folder, active)


def refine(lib, x, panorama, folder, active):
    from profiles import effects, observe, save_scene, scene
    analysis = folder / "Анализ"
    analysis.mkdir()
    save_scene(analysis / "Стерео.npz", panorama)
    report = dict(rate=RATE, samples=len(x), model_sha256=SHA, original=scene(panorama),
                  stems={}, cleanup={}, parts=[])

    def references():
        for i, name in enumerate(LABELS):
            if i != 4 and active & (1 << i):
                audio = decode(folder / (name + ".wav"))
                report["stems"][name] = scene(observe(audio))
                yield name, audio

    guitar = folder / "Гитары.wav"
    if guitar.exists():
        from cleanup import clean
        from guitar_parts import split
        # Only compare against sibling stems from this inference, never
        # arbitrary files in the input directory. Keep the original bus.
        original = decode(guitar)
        z = observe(original)
        report["stems"][LABELS[4]] = scene(z)
        report["effects"] = effects(original, z)
        prepared = clean(original, references(), x, report["cleanup"])
        n = split(lib, prepared, folder, panorama, report)
        print("Гитарные партии:", n, flush=True)
        if n > 1 or prepared is not original:
            backup = folder / "Общая дорожка"
            backup.mkdir()
            guitar.rename(backup / guitar.name)
        if prepared is not original:
            target = backup / "После очистки.wav" if n > 1 else guitar
            with wave.open(str(target), "wb") as w:
                w.setparams((2, 3, RATE, 0, "NONE", "NONE"))
                for j in range(0, len(prepared), RATE):
                    pcm = np.rint(prepared[j:j+RATE]*8388608).astype("<i4")
                    w.writeframesraw(pcm.view("u1").reshape(-1, 4)[:, :3].tobytes())
        for number, part in enumerate(report["parts"], 1):
            filename = f"Гитара {number}.wav" if n > 1 else guitar.name
            part["file"] = filename
            if not part["examples"]:
                continue
            # Audition the actual excerpts used to learn the profile,
            # before applying any of the final part masks.
            with wave.open(str(analysis / f"Образцы {number}.wav"), "wb") as w:
                w.setparams((2, 3, RATE, 0, "NONE", "NONE"))
                for start, end in part["examples"]:
                    clip = prepared[round(start*RATE):round(end*RATE)]
                    pcm = np.clip(np.rint(clip*8388608), -8388608, 8388607).astype("<i4")
                    w.writeframesraw(pcm.view("u1").reshape(-1, 4)[:, :3].tobytes())
                    w.writeframesraw(bytes(6*(RATE//5)))
    else:
        for _ in references():
            pass
    (analysis / "Гитары.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description="Разделить песню на дорожки")
    parser.add_argument("song", type=Path, nargs="?")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--all", action="store_true", help="Сохранить и тихие каналы")
    args = parser.parse_args()
    if not args.song:
        from tkinter.filedialog import askopenfilename
        path = askopenfilename(title="Выбери песню")
        if not path:
            return
        args.song = Path(path)
    source = args.song.resolve(strict=True)
    dest = args.output or source.with_name(source.stem + " — дорожки")
    if dest.exists() and args.output:
        parser.error("Папка уже существует, выбери новую")
    suffix = 2
    while dest.exists():
        dest = source.with_name(f"{source.stem} — дорожки ({suffix})")
        suffix += 1
    dest.parent.mkdir(exist_ok=True, parents=True)
    t = time.monotonic()
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        ready = Path(tmp) / "tracks"
        ready.mkdir()
        export(decode(source), ready, keep_all=args.all)
        ready.rename(dest)
    print(dest, round(time.monotonic()-t, 1), "с")
    if os.name == "nt" and not args.output:
        os.startfile(dest)


if __name__ == "__main__":
    main()
