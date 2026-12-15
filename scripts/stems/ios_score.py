"""iOS host for the same stereo windows and score decoder as Android."""
import ctypes as ct
from pathlib import Path
from types import SimpleNamespace

import numpy as np
from mobile_score import recognize
from separate import N

_renderer = None


def renderer():
    return _renderer


class Model:
    def __init__(self, folder, host, functions):
        self.host = host
        self.folder = Path(folder)
        ptr = ct.c_void_p
        self.open = ct.CFUNCTYPE(ct.c_int, ptr)(functions['open'])
        self.run = ct.CFUNCTYPE(ct.c_int, ptr, ptr, ptr, ptr)(functions['run'])
        self.release = ct.CFUNCTYPE(None, ptr)(functions['release'])
        self.update = ct.CFUNCTYPE(ct.c_int, ptr, ct.c_int)(functions['update'])
        self.buffers = []

    def start(self):
        if not self.open(self.host):
            raise RuntimeError("HTDemucs initialization failed")
        for name, count in [('input', 2*N), ('wave', 12*N), ('spectrum', 24*2049*340)]:
            self.buffers.append(np.memmap(self.folder/name, 'f', 'w+', shape=(count,)))

    def predict(self):
        if not self.run(self.host, *(x.ctypes.data for x in self.buffers)):
            raise RuntimeError("HTDemucs inference failed")

    def close(self):
        self.release(self.host)
        self.buffers.clear()

    def completed(self, done, total):
        if not self.update(self.host, int(100*(1+done)/(1+total))):
            raise InterruptedError()

    def progress(self, stage):
        if not self.update(self.host, -1):
            raise InterruptedError()


def analyze(folder, rate, host, functions):
    global _renderer
    # Explicit pointers keep the static Rust library private to the app.
    # The shared adapters set argtypes before the first call. Keep the actual
    # return types even for functions whose result they ignore.
    returns = dict(stems_new=ct.c_void_p, guitars_new=ct.c_void_p,
                   stems_stride=ct.c_size_t, stems_render=ct.c_size_t,
                   stems_active=ct.c_uint32, guitars_count=ct.c_size_t,
                   stem_features=ct.c_size_t)
    _renderer = SimpleNamespace(**{
        name: ct.CFUNCTYPE(returns.get(name))(address)
        for name, address in functions.items()
        if name.startswith(('stem', 'guitars_'))
    })
    try:
        return recognize(folder, rate, Model(folder, host, functions))
    finally:
        _renderer = None
