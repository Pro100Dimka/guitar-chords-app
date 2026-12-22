"""Verify overlap, stereo, order, tail and rejection of silence at the C boundary."""
from unittest.mock import Mock, patch
import tempfile
import wave
import numpy as np
from separate import cache_key, digest, export, LABELS, N, Path, previous, library, read_stem
import json
import separate


def check_capacity():
    import ctypes as ct
    budget = library().stems_capacity
    budget.argtypes = [ct.c_int32] * 4
    budget.restype = ct.c_int32
    for cores in (0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 16):
        for spare in (0, 767, 768, 1023, 1024, 1535, 1536, 1791, 1792, 2303, 2304, 2815, 2816, 3583, 3584, 8192):
            for pressure in (0, 1, 2):
                threads, overlap, workers, arena, spin, mapped = [
                    budget(mode, cores, spare, pressure) for mode in range(6)]
                parallel = cores >= 4 and pressure < 2
                cap = 2 if pressure == 2 else 6
                if cores >= 8 and pressure == 0 and arena:
                    cap = 7
                assert threads == max(1, min(cores, cap))
                assert overlap == (parallel and spare >= 2304)
                assert mapped == (parallel and spare >= 1024)
                assert workers == (3 if mapped and cores >= 6 and spare >= 1536 else 2 if mapped else 1)
                assert arena == (spare >= 1792)
                assert spin == (parallel and pressure == 0)
                concurrent = cores >= 6 and pressure == 0
                assert budget(6, cores, spare, pressure) == (
                    3 if concurrent and spare >= 3584 else 2 if concurrent and spare >= 2816 else 1)
                assert budget(7, cores, spare, pressure) == (concurrent and spare >= 768)


check_capacity()


# Compare all overlaps, both cropped edges, DC and Nyquist against a
# separate inverse real FFT. Preserve the existing waveform branch.
def check_inverse():
    rng = np.random.default_rng(5)
    spectrum = rng.standard_normal((2, 2049, 340), dtype="f")
    signal = rng.standard_normal(N, dtype="f")
    actual = signal.copy()
    library().stems_add_spectrum(spectrum.ctypes.data, actual.ctypes.data)
    frames = np.fft.irfft((spectrum[0]+1j*spectrum[1]).T, norm="ortho")
    window = np.hanning(4097)[:-1]
    expected = np.zeros(343*1024)
    norm = np.zeros_like(expected)
    for i, frame in enumerate(frames):
        region = slice(i*1024, i*1024+4096)
        expected[region] += frame*window
        norm[region] += window**2
    crop = slice(3584, 3584+N)
    np.testing.assert_allclose(actual, signal+expected[crop]/norm[crop], atol=3e-6)


check_inverse()


def check_stereo_seams():
    """Keep both planes distinct, including a one-sample final suffix."""
    lib = library()
    step = lib.stems_stride()
    overlap = N-step
    rng = np.random.default_rng(42)
    mix = np.zeros((N, 2), dtype="f")
    output = np.empty((6, N, 2), dtype="f")
    state = lib.stems_new()
    try:
        prev = None
        for size in (N, N, overlap+1):
            block = rng.standard_normal((6, 2, N), dtype="f")
            last = size < N
            count = lib.stems_render(state, mix.ctypes.data, block.ctypes.data,
                                     size, last, output.ctypes.data)
            assert count == (size if last else step)
            expected = block[:, :, :count].copy()
            if prev is not None:
                alpha = np.arange(overlap, dtype="f") / np.float32(overlap-1)
                expected[:, :, :overlap] = prev + alpha * (block[:, :, :overlap] - prev)
            np.testing.assert_array_equal(output[:, :count], expected.transpose(0, 2, 1))
            prev = block[:, :, step:].copy()
    finally:
        lib.stems_free(state)


check_stereo_seams()


def check_mobile_pcm():
    import ctypes as ct
    from mobile_score import resample
    lib = library()
    detect = lib.stems_mp3_preroll
    detect.argtypes = [ct.c_void_p, ct.c_size_t]
    detect.restype = ct.c_size_t
    for channels in (1, 2):
        x = np.zeros((1152, channels), 'f')
        assert detect(x.ctypes.data, channels) == 0
        x[576:, 0] = .01
        assert detect(x.ctypes.data, channels) == 0
        x[400, 0], x[552, 0] = .00004, .0002
        assert detect(x.ctypes.data, channels) == 576
        x[32, -1] = .00001
        assert detect(x.ctypes.data, channels) == 0
        x[32, -1], x[552, 0] = 0., .02
        assert detect(x.ctypes.data, channels) == 0
    rng = np.random.default_rng(55)
    for length in (91, 92, 93, 441, 442, 44100+37):
        pcm = rng.standard_normal((length, 2), dtype='f')
        expected = resample(pcm, 44100, 16000)
        np.testing.assert_array_equal(resample(pcm, 44100, 16000, lib), expected)


check_mobile_pcm()


def check_fallback(fast_cpu=False):
    # A failed accelerator call must retry the same window, including the final
    # padded block. Prefetch must not reorder or duplicate results.
    gpu, cpu = Mock(spec=separate.CpuNetwork) if fast_cpu else Mock(), Mock()
    gpu.get_providers.return_value = ["OpenVINO CPU FP32" if fast_cpu else "CUDAExecutionProvider"]
    gpu.run.return_value = [np.zeros(1, "f")]
    stride = library().stems_stride()
    x = np.zeros((N+1, 2), "f")
    x[0, 0], x[stride, 0] = .25, .5

    def predict(_, inputs):
        block = inputs["mix"]
        return [np.broadcast_to(block[:, None], (1, 6, 2, N))]

    cpu.run.side_effect = predict
    with patch.object(separate, "session", side_effect=[gpu, cpu]):
        blocks = list(separate.windows(x, stride))
    assert gpu.run.call_count == 1 and cpu.run.call_count == 2
    assert [(start, y[0, 0, 0, 0]) for start, y in blocks] == [(0, .25), (stride, .5)]
    assert not blocks[-1][1][..., N+1-stride:].any()


check_fallback()
check_fallback(fast_cpu=True)


def identity(x, stride):
    for start in range(0, len(x), stride):
        chunk = x[start:start+N]
        y = np.zeros((1, 6, 2, N), np.float32)
        y[0, 4, :, :len(chunk)] = chunk.T
        yield start, y
        if start + N >= len(x):
            break


for size in (17, N, N+1, 2*N+123):
    audio = np.random.default_rng(3).uniform(-.75, .75, (size, 2)).astype("f")
    with tempfile.TemporaryDirectory() as tmp:
        export(audio, Path(tmp), identity)
        path, = Path(tmp).glob("*.wav")
        assert path.stem == LABELS[4]
        with wave.open(str(path)) as w:
            assert w.getnframes() == size and w.getnchannels() == 2
            data = np.frombuffer(w.readframes(size), "u1").reshape(-1, 3).astype("i4")
            decoded = ((data[:, 0] << 8) | (data[:, 1] << 16) | (data[:, 2] << 24)) / 2**31
            assert np.max(abs(decoded - audio.ravel())) <= 2**-23
        np.testing.assert_array_equal(read_stem(path).ravel(), decoded)
        with tempfile.TemporaryDirectory() as mobile:
            export(audio, Path(mobile), identity, diagnostics=False)
            assert not (Path(mobile) / "Анализ").exists()
            assert digest(Path(mobile) / path.name) == digest(path)
with tempfile.TemporaryDirectory() as tmp:
    folder = Path(tmp)
    source = folder / 'input.wav'
    source.write_bytes(b'original')
    out = folder / 'output.wav'
    out.write_bytes(b'stem')
    key = cache_key(source, False)
    manifest = folder / 'Анализ' / 'Результат.json'
    manifest.parent.mkdir()
    manifest.write_text(json.dumps(dict(key=key, files={out.name: digest(out)})), encoding='utf8')
    assert previous(folder, key)
    assert not previous(folder, cache_key(source, True))
    source.write_bytes(b'changed')
    assert not previous(folder, cache_key(source, False))
    out.write_bytes(b'edit')
    assert not previous(folder, key)
    out.unlink()
    assert not previous(folder, key)
print("OK")
