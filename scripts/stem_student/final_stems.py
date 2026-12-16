"""Run full desktop post-processing on a candidate graph for listening tests."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path

from examples import add_spectrum, decode, library, session, windows
from separate import export


def separate(song, model, target):
    net = session(model)
    lib = library()

    def predict(audio, stride):
        with ThreadPoolExecutor(2) as pool:
            for start, buf, _ in windows(audio, stride):
                wave, spectrum = net.run(None, {'mix': buf})
                add_spectrum(wave, spectrum, pool, lib)
                yield start, wave

    target.mkdir(exist_ok=False)
    export(decode(song), target, predict)
    path = target/'Анализ'/'Гитары.json'
    report = json.loads(path.read_text(encoding='utf8'))
    report['model_sha256'] = hashlib.sha256(model.read_bytes()).hexdigest()
    path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf8')


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    for arg in ('song', 'model', 'target'):
        cli.add_argument(arg, type=Path)
    separate(**vars(cli.parse_args()))
