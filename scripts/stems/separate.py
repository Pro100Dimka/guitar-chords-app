"""PC adapter. FFmpeg supplies stereo PCM. ONNX Runtime runs the shared graph."""
import argparse
import ctypes as ct
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
if sys.platform != "ios":
    import subprocess
from concurrent.futures import ThreadPoolExecutor
import tempfile
import time
import wave

import numpy as np

MODEL = "https://huggingface.co/StemSplitio/htdemucs-6s-onnx/resolve/49df9b6989cf2150840ea65b0bef77a2e471b678/htdemucs_6s_fp16weights.onnx"
SHA = "7ce55792e2231c93fbf92de95f5fd5b3a5e6c89f7db690dfd693e8f1dce56869"
ROOT = Path(__file__).resolve().parent
CACHE = Path.home() / ".cache/freetune-stems"
N = 343980
RATE = 44100
LABELS = ["Ударные", "Бас", "Прочие звуки", "Вокал", "Гитары", "Фортепиано"]
GPU = CACHE / "gpu-1.32.0"
TOOLS = CACHE / "graph-tools"
CPU_RUNTIME = CACHE / "cpu-2026.5.1"
FAST_CPU = (CPU_RUNTIME / "openvino").is_dir() and not os.getenv("FREETUNE_ORT")
ACCELERATE = (os.name == "nt" and (GPU / "runtime").is_dir()
              and (GPU / "onnxruntime").is_dir() and not os.getenv("FREETUNE_CPU"))
if ACCELERATE:
    sys.path.insert(0, str(GPU))
    _dlls = os.add_dll_directory(str(GPU / "runtime"))
    os.environ["PATH"] = str(GPU / "runtime") + os.pathsep + os.environ["PATH"]


def optimized(path, external_fft=False, portable=False):
    if not (TOOLS / "onnx").exists():
        return path
    version = hashlib.sha256((ROOT / "fast_graph.py").read_bytes()).hexdigest()[:16]
    mode = "portable" if portable else "fft" if external_fft else "dense"
    target = CACHE / f"{SHA[:16]}-{version}-{mode}.onnx"
    if not target.exists():
        sys.path.append(str(TOOLS))
        from fast_graph import build
        with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
            candidate = Path(tmp) / "model.onnx"
            build(path, candidate, external_fft, portable)
            candidate.replace(target)
    return target


class CpuNetwork:
    """Run the standard ONNX graph with FP32 kernels on the local CPU."""

    def __init__(self, path):
        sys.path.append(str(CPU_RUNTIME))
        import openvino as ov
        self.core = ov.Core()
        self.network = self.core.compile_model(str(path), "CPU", {
            "INFERENCE_PRECISION_HINT": "f32", "NUM_STREAMS": "1",
            "INFERENCE_NUM_THREADS": os.cpu_count() or 4})
        self.request = self.network.create_infer_request()
        self.shapes = [tuple(port.shape) for port in self.network.outputs]
        if self.shapes != [(1, 6, 2, N), (12, 2, 2049, 340)]:
            raise ValueError("Unexpected CPU graph outputs")

    def get_providers(self):
        return ["OpenVINO CPU FP32"]

    def run(self, _, inputs):
        # The next prediction can start before Rust finishes synthesis.
        # Keep independent output arrays instead of borrowing request memory.
        result = self.request.infer({0: inputs["mix"]}, share_inputs=True, share_outputs=False)
        return [result[0], result[1]]


def session(cpu=False, ort_only=False, *, deterministic=False):
    import urllib.request
    import onnxruntime as ort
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
    options.enable_mem_pattern = False
    if deterministic:
        # Tiny changes in stem samples can flip borderline note decisions.
        options.use_deterministic_compute = True
    # Leave CPU capacity for inverse FFT, overlap-add and PCM packing.
    cores = os.cpu_count() or 4
    options.intra_op_num_threads = min(cores, max(10, cores-4), 16)
    try:
        gpu = ACCELERATE and not cpu and "CUDAExecutionProvider" in ort.get_available_providers()
        if not gpu and FAST_CPU and not ort_only and (TOOLS / "onnx").exists():
            try:
                return CpuNetwork(optimized(path, external_fft=True, portable=True))
            except Exception as error:
                print("Переход на ONNX Runtime CPU:", error, flush=True)
        fast = optimized(path, external_fft=not gpu)
        if fast != path:
            providers = ["CPUExecutionProvider"]
            if gpu:
                options.intra_op_num_threads = 4
                providers.insert(0, ("CUDAExecutionProvider", {
                    "arena_extend_strategy": "kSameAsRequested", "use_tf32": "0",
                    "cudnn_conv_algo_search": "HEURISTIC", "cudnn_conv_use_max_workspace": "0"}))
            return ort.InferenceSession(str(fast), options, providers=providers)
    except Exception as error:
        print("Используется исходная модель на CPU:", error, flush=True)
    return ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])


def decode(source):
    data = subprocess.check_output(["ffmpeg", "-nostdin", "-v", "error", "-i", str(source),
                                    "-map", "0:a:0", "-ac", "2", "-ar", str(RATE),
                                    "-f", "f32le", "-"])
    if not data:
        raise ValueError("Empty input")
    return np.frombuffer(data, "<f4").reshape(-1, 2)


def validate_prediction(y):
    if y.shape != (1, 6, 2, N):
        raise ValueError("Invalid model output")
    if not np.isfinite(y).all():
        raise ValueError("Non-finite prediction")


def add_spectrum(y, spectrum, workers, lib):
    if (y.shape != (1, 6, 2, N) or spectrum.shape != (12, 2, 2049, 340)
            or any(a.dtype != np.float32 or not a.flags.c_contiguous for a in (y, spectrum))
            or not y.flags.writeable):
        raise ValueError("Invalid synthesis buffers")
    channels = y.reshape(12, N)

    def add(i):
        lib.stems_add_spectrum(spectrum[i].ctypes.data, channels[i].ctypes.data)

    list(workers.map(add, range(12)))
    validate_prediction(y)


def windows(x, stride):
    net = session()
    lib = library()
    print(net.get_providers()[0], flush=True)

    def predict(start):
        nonlocal net
        stop = min(len(x), start + N)
        chunk = np.zeros((1, 2, N), np.float32)
        chunk[0, :, :stop-start] = x[start:stop].T

        def run():
            outputs = net.run(None, {"mix": chunk})
            if len(outputs) == 1:
                # Validate before submitting another GPU call, so a failed
                # prediction can still rerun this very window on the CPU.
                validate_prediction(outputs[0])
            return outputs

        try:
            return run()
        except Exception:
            if "CUDAExecutionProvider" in net.get_providers():
                print("Переход на CPU", flush=True)
                net = session(cpu=True, ort_only=True)
            elif isinstance(net, CpuNetwork):
                print("Переход на ONNX Runtime CPU", flush=True)
                net = session(cpu=True, ort_only=True)
            else:
                raise
            return run()

    # One prediction ahead, bounded even on hour-long recordings.
    with ThreadPoolExecutor(4) as workers, ThreadPoolExecutor(1) as pool:
        pending = pool.submit(predict, 0)
        for start in range(0, len(x), stride):
            outputs = pending.result()
            last = start+N >= len(x)
            if not last:
                pending = pool.submit(predict, start+stride)
            # The waveform and spectrum are owned by this prediction.
            # Overlap inverse FFT and PCM writing with the next forward pass.
            y = outputs[0]
            if len(outputs) != 1:
                add_spectrum(*outputs, workers, lib)
            del outputs
            yield start, y
            print(f"{min(start+N, len(x)) / len(x):.0%}", flush=True)
            if last:
                break



def library():
    if sys.platform == 'ios':
        from ios_score import renderer
        return configure(renderer())
    if hasattr(sys, 'getandroidapilevel'):
        return configure(ct.CDLL("libfreetune_song_fingerprint.so"))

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
    return configure(ct.CDLL(str(dll)))


def configure(lib):
    ptr = ct.c_void_p
    lib.stems_new.restype = ptr
    lib.stems_stride.restype = ct.c_size_t
    lib.stems_render.argtypes = [ptr, ptr, ptr, ct.c_size_t, ct.c_uint8, ptr]
    lib.stems_render.restype = ct.c_size_t
    lib.stems_active.argtypes = [ptr]
    lib.stems_active.restype = ct.c_uint32
    lib.stems_free.argtypes = [ptr]
    lib.stems_add_spectrum.argtypes = [ptr, ptr]
    lib.stems_add_spectrum.restype = None
    return lib


def pack_pcm24(pcm):
    """Drop sign-extension bytes without Python's strided tobytes copy."""
    source = pcm.view("u1").reshape(-1, 4)
    packed = np.empty((len(source), 3), dtype="u1")
    for byte in range(3):
        packed[:, byte] = source[:, byte]
    return memoryview(packed.reshape(-1))


def export(x, folder, blocks=windows, keep_all=False, *, on_cleaned=None, diagnostics=True, single_bus=False,
           guitar_types=False, allow_prefetch=None):
    lib = library()
    stride = lib.stems_stride()
    if x.dtype != np.float32 or not x.flags.c_contiguous or x.shape != (len(x), 2):
        raise ValueError("Expected interleaved float32 stereo")
    from profiles import observe
    panorama = observe(x) if diagnostics or not single_bus else None

    def chunks():
        for start, y in blocks(x, stride):
            yield start, x[start:start+N], y, start+N >= len(x)

    written, active = render_stems(lib, folder, chunks(), keep_all, allow_prefetch=allow_prefetch)
    if written != len(x):
        raise ValueError("Incomplete audio")
    refine(lib, x, panorama, folder, active, on_cleaned=on_cleaned, diagnostics=diagnostics,
           single_bus=single_bus, guitar_types=guitar_types)


def render_stems(lib, folder, chunks, keep_all=False, *, allow_prefetch=None):
    """Commit windows once, in order. The producer confirms the final window."""
    from contextlib import ExitStack
    stride = lib.stems_stride()
    with ExitStack() as stack:
        state = lib.stems_new()
        stack.callback(lib.stems_free, state)
        output = np.empty((6, N, 2), np.float32)
        writers = []
        for label in LABELS:
            w = stack.enter_context(wave.open(str(folder / (label + ".wav")), "wb"))
            w.setparams((2, 3, RATE, 0, "NONE", "NONE"))
            writers.append(w)
        def write(block, size):
            for w, stem in zip(writers, block, strict=True):
                pcm = stem[:size]
                np.multiply(pcm, 8388608, out=pcm)
                np.rint(pcm, out=pcm)
                np.clip(pcm, -8388608, 8388607, out=pcm)
                w.writeframesraw(pack_pcm24(pcm.astype("<i4")))

        # Only the renderer owns output. A single writer can pack the
        # previous block during inference without copying model tensors.
        spare = writer = pending = None
        written = 0
        last = False
        for start, mix, y, final in chunks:
            valid = len(mix)
            if (last or start != written or y.shape != (1, 6, 2, N) or y.dtype != np.float32
                    or not 0 < valid <= N or (not final and valid != N)
                    or mix.shape != (valid, 2) or mix.dtype != np.float32 or not mix.flags.c_contiguous):
                raise ValueError("Bad stem block")
            last = final
            y = np.ascontiguousarray(y)
            count = lib.stems_render(state, mix.ctypes.data, y.ctypes.data, valid, last, output.ctypes.data)
            if count != (valid if last else stride):
                raise ValueError("Renderer length error")
            if pending is not None:
                pending.result()
                pending = None
            if not last and allow_prefetch and allow_prefetch():
                if writer is None:
                    writer = stack.enter_context(ThreadPoolExecutor(1))
                if spare is None:
                    spare = np.empty_like(output)
                pending = writer.submit(write, output, count)
                output, spare = spare, output
            else:
                spare = None
                write(output, count)
            written += count
        if not last:
            raise ValueError("Incomplete audio")
        active = lib.stems_active(state)
    for i, label in enumerate(LABELS):
        if not active & (1 << i) and not keep_all:
            # Only private temporary outputs created by this invocation.
            (folder / (label + ".wav")).unlink()
    if not active and not keep_all:
        raise ValueError("Не обнаружено активных дорожек")
    return written, active


def read_stem(path):
    """Read only the adapter's own stereo PCM24, without a decoder process."""
    with wave.open(str(path), "rb") as w:
        if (w.getnchannels(), w.getsampwidth(), w.getframerate()) != (2, 3, RATE):
            raise ValueError("Expected stereo PCM24 at 44100 Hz")
        n = w.getnframes()
        out = np.empty((n, 2), dtype="f")
        for start in range(0, n, 131072):
            chunk = out[start:start+131072]
            # One prefix byte permits a signed 32-bit view at stride 3.
            # Discard the low byte belonging to the preceding sample.
            data = b"\0"+w.readframes(len(chunk))
            samples = np.ndarray(chunk.shape, "<i4", data, strides=(6, 3))
            np.right_shift(samples, 8, out=chunk)
            chunk *= 2**-23
    return out


def split_types(prepared, folder):
    """Desktop research only. Isolate the model and release GPU memory on exit."""
    interpreter = os.environ.get("FREETUNE_TORCH_PYTHON")
    command = [interpreter] if interpreter else ["py", "-3.14"]
    worker = ROOT.parent / "recognition-benchmark" / "guitar_types.py"
    electric = folder / "Электрогитара.wav"
    if electric.exists():
        raise FileExistsError(electric)
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        source = Path(tmp) / "bus.wav"
        with wave.open(str(source), "wb") as w:
            w.setparams((2, 3, RATE, 0, "NONE", "NONE"))
            for j in range(0, len(prepared), RATE):
                pcm = np.clip(np.rint(prepared[j:j+RATE]*8388608), -8388608, 8388607)
                w.writeframesraw(pack_pcm24(pcm.astype("<i4")))
        print("Выделение электрогитары…", flush=True)
        subprocess.run([*command, "-B", worker, source, tmp], check=True, timeout=115)
        acoustic = read_stem(Path(tmp) / "Гитары.wav")
        if acoustic.shape != prepared.shape:
            raise ValueError("Guitar length changed")
        (Path(tmp) / electric.name).rename(electric)
        return acoustic


def refine(lib, x, panorama, folder, active, *, on_cleaned=None, diagnostics=True, single_bus=False,
           guitar_types=False):
    from profiles import effects, observe, save_scene, scene
    analysis = folder / "Анализ"
    if diagnostics:
        analysis.mkdir()
        save_scene(analysis / "Стерео.npz", panorama)
    report = dict(rate=RATE, samples=len(x), model_sha256=SHA, original=scene(panorama) if diagnostics else None,
                  stems={}, cleanup={}, parts=[])

    def references():
        names = [name for i, name in enumerate(LABELS) if i != 4 and active & (1 << i)]
        if not diagnostics and len(original) < MIN_CLEAN_SAMPLES:
            return
        # Read serially on phones without retaining the last Future or PCM.
        width = 1 if sys.platform == "ios" or hasattr(sys, "getandroidapilevel") else min(3, max(1, 320_000_000 // x.nbytes))
        if width == 1 and not diagnostics:
            for name in names:
                yield name, read_stem(folder / (name + ".wav"))
            return

        def read(name):
            audio = read_stem(folder / (name + ".wav"))
            return audio, scene(observe(audio)) if diagnostics else None

        # Retain the original cleanup order. Limit concurrent decoded PCM.
        with ThreadPoolExecutor(width) as pool:
            for j in range(0, len(names), width):
                group = names[j:j+width]
                for name, (audio, info) in zip(group, pool.map(read, group)):
                    report["stems"][name] = info
                    yield name, audio

    guitar = folder / "Гитары.wav"
    if guitar.exists():
        from cleanup import MIN_CLEAN_SAMPLES, clean
        from polish import polish
        # Only compare against sibling stems from this inference, never
        # arbitrary files in the input directory. Keep the original bus.
        original = read_stem(guitar)
        if diagnostics:
            z = observe(original)
            report["stems"][LABELS[4]] = scene(z)
            report["effects"] = effects(original, z)
        prepared = clean(original, references(), x, report["cleanup"])
        prepared = polish(prepared, report["cleanup"])
        if on_cleaned:
            on_cleaned()
        if diagnostics and prepared is not original:
            report["after_cleanup"] = scene(observe(prepared))
            report["change_rms_ratio"] = float(np.sqrt(
                np.sum((original-prepared)**2)/(np.sum(original**2)+1e-15)))
        if guitar_types:
            prepared = split_types(prepared, folder)
        if single_bus:
            n = 1
        else:
            from guitar_parts import split
            n = split(lib, prepared, folder, panorama, report, diagnostics=diagnostics)
            print("Гитарные партии:", n, flush=True)
        if n > 1 or prepared is not original:
            backup = folder / "Общая дорожка"
            backup.mkdir()
            guitar.rename(backup / guitar.name)
        # Keep the cleaned stereo bus for the desktop role detector. The
        # spatial splitter may have separated positions rather than playing styles.
        arrangement = n == 2 and os.environ.get("FREETUNE_PART_ARRANGEMENT") == "1"
        if prepared is not original and (diagnostics or n == 1 or arrangement):
            target = backup / "После очистки.wav" if n > 1 else guitar
            with wave.open(str(target), "wb") as w:
                w.setparams((2, 3, RATE, 0, "NONE", "NONE"))
                for j in range(0, len(prepared), RATE):
                    pcm = np.rint(prepared[j:j+RATE]*8388608).astype("<i4")
                    w.writeframesraw(pack_pcm24(pcm))
        if not diagnostics:
            return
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
                    w.writeframesraw(pack_pcm24(pcm))
                    w.writeframesraw(bytes(6*(RATE//5)))
    elif not diagnostics:
        return
    else:
        for _ in references():
            pass
    (analysis / "Гитары.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def cache_key(source, keep_all, score=True):
    code = ("separate.py", "core.rs", "guitars.rs", "fast_graph.py",
            "cleanup.py", "polish.py", "reflections.py", "guitar_parts.py", "profiles.py")
    if score:
        native = "../../android/song-fingerprint/"
        code += ("score.py", "score_midi.py", "score_xml.py", "features.rs", "observations.py", "pulse.py", "notation.py",
                 "fretboard.py", "phrases.py", "drum_score.py", "vocal_score.py",
                 native+"src/chord_notes.rs", native+"src/beat_model.rs",
                 native+"models/beat-this/small0.nnef.tar", native+"models/basic-pitch/nmp.nnef.tar")
    key = [digest(source), SHA, keep_all, score, ACCELERATE, FAST_CPU, (TOOLS / "onnx").exists(),
           np.__version__, *[digest(ROOT / f) for f in code]]
    return hashlib.sha256(json.dumps(key).encode()).hexdigest()


def previous(folder, key):
    try:
        info = json.loads((folder / "Анализ" / "Результат.json").read_text("utf8"))
        if info["key"] != key or not info["files"]:
            return False
        for name, checksum in info["files"].items():
            path = (folder / name).resolve()
            if not path.is_relative_to(folder.resolve()) or digest(path) != checksum:
                return False
        return True
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return False


def compact_tracks(ready, result, weights=None):
    """Try an optional second pass only when the spatial splitter kept one guitar."""
    guitar = ready / "Гитары.wav"
    split = False
    if weights and list(ready.glob("Гитар*.wav")) == [guitar]:
        interpreter = os.environ.get("FREETUNE_TORCH_PYTHON")
        command = [interpreter] if interpreter else ["py", "-3.14"]
        worker = ROOT.parent / "recognition-benchmark" / "mono_roles.py"
        proposal = ready.parent / "proposal"
        subprocess.run([*command, "-B", worker, guitar, weights, proposal], check=True)
        split = all((proposal / f"Гитара {i}.wav").is_file() for i in (1, 2))
    result.mkdir()
    if split:
        for i in (1, 2):
            name = f"Гитара {i}.wav"
            (proposal / name).rename(result / name)
    for stem in ready.glob("*.wav"):
        if not split or stem != guitar:
            stem.rename(result / stem.name)


def main():
    parser = argparse.ArgumentParser(description="Разделить песню на дорожки")
    parser.add_argument("song", type=Path, nargs="?")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--all", action="store_true", help="Сохранить и тихие каналы")
    parser.add_argument("--fresh", action="store_true", help="Повторить вычисления")
    parser.add_argument("--ensemble", action="store_true", help="Распознавать ноты с GTP, GAPS и Klangio")
    parser.add_argument("--compact", action="store_true", help="Сохранить только дорожки WAV и Партитура.xml")
    parser.add_argument("--stems-only", action="store_true", help="Только разделить аудио")
    parser.add_argument("--guitar-types", action="store_true",
                        help="Локальный эксперимент DeFormer-S (CC BY-NC), до деления на партии")
    parser.add_argument("--single-guitar-bus", action="store_true",
                        help="Распознавать по одной общей стереодорожке гитар")
    parser.add_argument("--from-stems", type=Path, help="Построить табы по готовым дорожкам")
    parser.add_argument("--same-pan-weights", type=Path,
                        help="Экспериментальное разделение гитар по характеру игры (веса lead)")
    args = parser.parse_args()
    if args.guitar_types and not args.stems_only:
        parser.error("--guitar-types требует --stems-only")
    if args.single_guitar_bus and (not args.compact or not args.ensemble or args.from_stems):
        parser.error("--single-guitar-bus требует --compact --ensemble без --from-stems")
    if args.same_pan_weights:
        if not args.compact or args.from_stems or not args.same_pan_weights.is_file():
            parser.error("--same-pan-weights требует файл весов и --compact без --from-stems")
    if not args.song:
        from tkinter.filedialog import askopenfilename
        path = askopenfilename(title="Выбери песню")
        if not path:
            return
        args.song = Path(path)
    source = args.song.resolve(strict=True)
    t = time.monotonic()
    raw_args = []
    if args.ensemble:
        def transcribe(song, folder, target):
            interpreter = os.environ.get("FREETUNE_TORCH_PYTHON")
            command = [interpreter] if interpreter else ["py", "-3.14"]
            worker = ROOT.parent / "recognition-benchmark" / "desktop_ensemble.py"
            subprocess.run([*command, "-B", worker, song, folder, target, *raw_args], check=True)
    else:
        from functools import partial
        import score
        transcribe = partial(score.transcribe, include_vocals=True)
    score_name = "Партитура.xml" if args.compact else "Партитура"
    if args.from_stems:
        if args.stems_only or not args.from_stems.is_dir():
            parser.error("Для --from-stems укажите папку с партиями гитар")
        target = args.output or args.from_stems / score_name
        if args.compact and target.suffix.lower() != ".xml":
            target = target / score_name
        if target.exists():
            parser.error("Укажите новую папку партитуры через --output")
        target.parent.mkdir(exist_ok=True, parents=True)
        transcribe(source, args.from_stems, target)
        print(target, round(time.monotonic()-t, 1), "с")
        return
    key = None if args.compact else cache_key(source, args.all, not args.stems_only)
    if args.guitar_types:
        args.fresh = True
        key = "guitar-types-" + key if key else None
    if args.compact:
        args.fresh = True
    elif args.ensemble and not args.stems_only:
        key = "ensemble-" + key
        args.fresh = True
    dest = args.output or source.with_name(source.stem + " — дорожки")
    if dest.exists() and args.output:
        parser.error("Папка уже существует, выбери новую")
    suffix = 2
    while dest.exists():
        if not args.fresh and previous(dest, key):
            print("Готовые дорожки проверены", dest, round(time.monotonic()-t, 2), "с")
            if os.name == "nt":
                os.startfile(dest)
            return
        dest = source.with_name(f"{source.stem} — дорожки ({suffix})")
        suffix += 1
    dest.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        ready = Path(tmp) / "tracks"
        ready.mkdir()
        export(decode(source), ready, keep_all=args.all, diagnostics=not args.compact,
               single_bus=args.single_guitar_bus, guitar_types=args.guitar_types)
        raw = ready / "Общая дорожка" / "Гитары.wav"
        if args.single_guitar_bus:
            raw_args.append("--single-guitar-bus")
        elif os.environ.get("FREETUNE_WIDE_LEAD") == "1" and raw.is_file():
            raw_args.append(raw)
        if args.compact:
            # Keep the original guitar bus inside the temporary workspace.
            result = Path(tmp) / "result"
            compact_tracks(ready, result, None if args.single_guitar_bus else args.same_pan_weights)
            if (args.ensemble and os.environ.get("FREETUNE_PART_ARRANGEMENT") == "1"
                    and len(list(result.glob("Гитар*.wav"))) == 2):
                cleaned = raw.with_name("После очистки.wav")
                bus = next((p for p in (cleaned, ready / "Гитары.wav", raw) if p.is_file()), None)
                if bus is not None:
                    raw_args.extend(["--arrangement-bus", bus])
            ready = result
        if not args.stems_only and any(ready.glob("Гитар*.wav")):
            print("Ритм и гитарные партии…", flush=True)
            try:
                transcribe(source, ready, ready / score_name)
            except Exception as error:
                # Keep the completed separation on a missing toolchain or
                # failed model, but never cache an incomplete score as valid.
                ready.rename(dest)
                raise RuntimeError(f"Дорожки сохранены в {dest}. Ошибка партитуры: {error}") from error
        if not args.compact:
            files = {str(p.relative_to(ready)): digest(p) for p in ready.rglob("*") if p.is_file()}
            (ready / "Анализ" / "Результат.json").write_text(
                json.dumps(dict(key=key, files=files), ensure_ascii=False), encoding="utf8")
        ready.rename(dest)
    print(dest, round(time.monotonic()-t, 1), "с")
    if os.name == "nt" and not args.output:
        os.startfile(dest)


if __name__ == "__main__":
    main()
