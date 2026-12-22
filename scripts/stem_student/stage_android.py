"""Stage isolated Dev assets. Never modify the app's model or source tree."""
from pathlib import Path
import argparse
import hashlib
import json
import shutil

HERE = Path(__file__).resolve().parent
ENTRY = """
# Isolated Dev APK only.
_original_recognize = recognize


def recognize(folder, rate, model, streaming=False):
    from student_stream import render_during_decode
    import cleanup, polish, guitar_parts, score
    from contextlib import ExitStack
    from functools import wraps
    from time import monotonic

    def measured(fn):
        @wraps(fn)
        def run(*args, **kwargs):
            start = monotonic()
            result = fn(*args, **kwargs)
            model.progress(f"Student {fn.__name__}_ms={round(1000*(monotonic()-start))}")
            return result
        return run

    # The isolated instrumentation process handles exactly one import.
    with ExitStack() as stack:
        for module, names in ((cleanup, ('clean', 'spectral_copy', 'echo')),
                              (polish, ('polish', 'suppress')),
                              (guitar_parts, ('split', 'delayed_copy')),
                              (score, ('clock', 'candidates', 'choose_positions', 'review_phrases'))):
            for name in names:
                fn = getattr(module, name)
                stack.callback(setattr, module, name, fn)
                setattr(module, name, measured(fn))
        return _original_recognize(folder, rate, model, streaming,
                                   early_renderer=render_during_decode)
"""


def stage(checkpoint, original, dest):
    meta = json.loads((checkpoint/'manifest.json').read_text())
    if hashlib.sha256((original/'htdemucs.onnx').read_bytes()).hexdigest() != meta['teacher']:
        raise ValueError('Unexpected comparison model')
    if meta['architecture'] not in ('ContextNet', 'StereoNet', 'SpatialNet', 'VocalNet', 'SparseRoFormer'):
        raise ValueError('Expected a streaming student checkpoint')
    dest.mkdir(parents=True, exist_ok=False)
    assets, python = dest/'assets', dest/'python'
    assets.mkdir()
    python.mkdir()
    shutil.copyfile(checkpoint/'student.onnx', assets/'htdemucs.onnx')
    shutil.copyfile(original/'beat.onnx', assets/'beat.onnx')
    for name in ('score pulse fretboard notation phrases mobile_score bass_score drum_score profiles cleanup '
                 'polish reflections guitar_parts separate').split():
        shutil.copyfile(HERE.parent/'stems'/f'{name}.py', python/f'{name}.py')
    shutil.copyfile(HERE/'student_stream.py', python/'student_stream.py')
    with (python/'mobile_score.py').open('a', encoding='utf8') as out:
        out.write(ENTRY)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    for name in ('checkpoint', 'original', 'dest'):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    stage(args.checkpoint, args.original, args.dest)
