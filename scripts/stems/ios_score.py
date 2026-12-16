"""iOS host for the same stereo windows and score decoder as Android."""
import os
import sys

_renderer = None


def renderer():
    return _renderer


class Model:
    def __init__(self, folder, host, functions):
        import ctypes as ct
        from pathlib import Path
        self.host = host
        self.folder = Path(folder)
        ptr = ct.c_void_p
        self.open = ct.CFUNCTYPE(ct.c_int, ptr)(functions['open'])
        self.run = ct.CFUNCTYPE(ct.c_int, ptr, ptr, ptr, ptr)(functions['run'])
        self.release = ct.CFUNCTYPE(None, ptr)(functions['release'])
        self.update = ct.CFUNCTYPE(ct.c_int, ptr, ct.c_int)(functions['update'])
        self.capacity = (ct.CFUNCTYPE(ct.c_int, ct.c_int)(functions['capacity'])
                         if 'capacity' in functions else None)
        self.buffers = []
        self.metrics = []
        self.coreml = False

    def start(self):
        import numpy as np
        from separate import N
        import time
        started = time.monotonic()
        backend = self.open(self.host)
        if not backend:
            raise RuntimeError("HTDemucs initialization failed")
        self.coreml = backend == 2
        self.metrics.append(f"HTDemucs session_ms={round(1000*(time.monotonic()-started))} "
                            f"provider={'CoreML' if self.coreml else 'CPU'}")
        if not self.reserveSlot():
            for name, shape in [('input', (2, N)), ('wave', (1, 6, 2, N)),
                                ('spectrum', (12, 2, 2049, 340))]:
                self.buffers.append(np.memmap(self.folder/name, 'f', 'w+', shape=shape))

    def cleanupWorkers(self):
        return self.capacity(2) if self.capacity else 1

    def parallelWindows(self):
        if self.coreml:
            return 1
        return self.capacity(6) if self.capacity else 1

    def canContinueParallel(self):
        return bool(self.capacity and self.capacity(7))

    def reserveSlot(self):
        import numpy as np
        from separate import N
        if not self.capacity or not self.capacity(1) or len(self.buffers) not in (0, 3, 6):
            return False
        try:
            extra = [np.empty((2, N), 'f'), np.empty((1, 6, 2, N), 'f'),
                     np.empty((12, 2, 2049, 340), 'f')]
        except (OSError, MemoryError):
            return False
        self.buffers.extend(extra)
        return True

    def slotBuffers(self, slot):
        source, wave, spectrum = self.buffers[slot*3:slot*3+3]
        return source, (wave, spectrum)

    def predict(self):
        self.predictSlot(0)

    def predictSlot(self, slot):
        source, (wave, spectrum) = self.slotBuffers(slot)
        status = self.run(self.host, source.ctypes.data, wave.ctypes.data, spectrum.ctypes.data)
        if not status:
            raise RuntimeError("HTDemucs inference failed")
        if status == 2:
            self.metrics.append("HTDemucs CoreML window retried on CPU")
            self.coreml = False

    def close(self):
        self.release(self.host)
        self.buffers.clear()

    def completed(self, done, total):
        if not self.update(self.host, int(100*(1+done)/(1+total))):
            raise InterruptedError()

    def progress(self, stage):
        if stage.startswith(("HTDemucs inference_ms=", "Stages total_ms=")):
            self.metrics.append(stage)
        if not self.update(self.host, -1):
            raise InterruptedError()


def recognize(folder, rate, model):
    from mobile_score import recognize as run
    return run(folder, rate, model)


def analyze(folder, rate, host, functions):
    # Swift removes the working directory on return. Keep only the last
    # failure, outside tmp, without recording PCM, titles or local variables.
    if sys.platform != "ios":
        return _analyze(folder, rate, host, functions)
    root = os.path.dirname(os.path.dirname(os.fspath(folder)))
    log = os.path.join(root, "Documents", "FreeTune-analysis.txt")

    def record(message):
        try:
            with open(log, "w", encoding="utf8") as out:
                out.write(message.replace(root, "<container>")[:8192])
        except OSError:
            pass

    record("Starting Python adapter")
    metrics = []
    try:
        result = _analyze(folder, rate, host, functions, metrics)
    except InterruptedError:
        record("Cancelled")
        raise
    except Exception as error:
        lines = []
        while error is not None:
            lines.append(f"{type(error).__name__}: {error}")
            tb = error.__traceback__
            while tb:
                code = tb.tb_frame.f_code
                lines.append(f"{os.path.basename(code.co_filename)}:{tb.tb_lineno} {code.co_name}")
                tb = tb.tb_next
            error = error.__cause__ or error.__context__
            if len(lines) > 100:
                break
        record("\n".join(lines))
        raise
    record("\n".join(["Score generated", *metrics]))
    return result


def _analyze(folder, rate, host, functions, metrics=None):
    import ctypes as ct
    from types import SimpleNamespace
    global _renderer
    # Explicit pointers keep the static Rust library private to the app.
    # The shared adapters set argtypes before the first call. Keep the actual
    # return types even for functions whose result they ignore.
    returns = dict(stems_new=ct.c_void_p, guitars_new=ct.c_void_p,
                   stems_stride=ct.c_size_t, stems_render=ct.c_size_t,
                   stems_active=ct.c_uint32, guitars_count=ct.c_size_t,
                   stems_resample_16k=ct.c_size_t, stem_features=ct.c_size_t)
    _renderer = SimpleNamespace(**{
        name: ct.CFUNCTYPE(returns.get(name))(address)
        for name, address in functions.items()
        if name.startswith(('stem', 'guitars_'))
    })
    try:
        model = Model(folder, host, functions)
        result = recognize(folder, rate, model)
        if metrics is not None:
            metrics.extend(model.metrics)
        return result
    finally:
        _renderer = None
