"""Verify overlap, stereo, order, tail and rejection of silence at the C boundary."""
import tempfile
import wave
import numpy as np
from separate import cache_key, digest, export, LABELS, N, Path, previous
import json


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
