"""Short stage-1 GTP experiment. Requires GTP on PYTHONPATH and GuitarSet ZIPs.

Reference checkout: https://github.com/maxdubakov/gtp at
1004eabb386670aa2336d9375019b0b0b502ac7a. Use the dependencies of that checkout
and scipy. Weights: xavriley/midi-transcription-models/guitar-fl.pth.
We only use players 00 through 04 for training. No user scores or songs.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import random
import time
import zipfile

import numpy as np
from scipy.io import wavfile
from scipy.signal import resample_poly

PLAYERS = frozenset(('00', '01', '02', '03', '04'))
FL_SHA = '50d93dba89bdd3401849bc735614478e83d9f46d21fa3f71d8aca5acc0a52028'


def split(names):
    keys = sorted(s[:-5] for s in names if s.endswith('.jams') and '/' not in s)
    train = [s for s in keys if s.partition('_')[0] in PLAYERS]
    test = [s for s in keys if s.startswith('05_')]
    if len(set(train)) != 300 or len(set(test)) != 60 or len(keys) != 360:
        raise ValueError('Expected 300 train and 60 held-out GuitarSet recordings')
    return train, test


def example(audio, labels, key):
    rate, x = wavfile.read(io.BytesIO(audio.read(key+'_mic.wav')))
    if x.ndim != 1 or x.dtype != np.int16:
        raise ValueError('Expected GuitarSet mono microphone PCM16')
    y = resample_poly(x.astype(np.float32)/32768., 16000, rate)
    annotations = json.loads(labels.read(key+'.jams'))['annotations']
    notes = [dict(onset_time=n['time'], offset_time=n['time']+n['duration'],
                  midi_note=round(n['value']),
                  velocity=int(n['confidence']) if n['confidence'] is not None else 64)
             for a in annotations if a['namespace'] == 'note_midi' for n in a['data']]
    return y, notes


def load_riley(weights):
    import torch
    from gtp.stage1.model.kong import Regress_onset_offset_frame_velocity_CRNN

    with weights.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != FL_SHA:
            raise ValueError('Unexpected Riley checkpoint')
    model = Regress_onset_offset_frame_velocity_CRNN(100, 88)
    # The SHA-pinned checkpoint also contains the NumPy sampler state.
    with torch.serialization.safe_globals([
        (np._core.multiarray._reconstruct, 'numpy.core.multiarray._reconstruct'),
        np.ndarray, np.dtype, np.dtypes.Float32DType, np.dtypes.Float64DType,
        np.dtypes.Int64DType
    ]):
        state = torch.load(weights, map_location='cpu', weights_only=True)
    model.load_state_dict(state['model'])
    return model


def train(directory, weights, output, steps, seconds, full=False):
    import torch
    from gtp.stage1.model.losses import regress_onset_offset_frame_velocity_bce
    from gtp.stage1.data import TargetProcessor

    if output.exists() or steps < 1 or seconds <= 0:
        raise ValueError('Expected unused output and positive limits')
    rng = random.Random(17)
    torch.manual_seed(17)
    model = load_riley(weights)
    device = 'cuda' if full and torch.cuda.is_available() else 'cpu'
    model.to(device).train(full)
    batch_size = 4 if full else 1
    if not full:
        # Preserve batch-norm statistics and disable dropout for the small pilot.
        for name, param in model.named_parameters():
            param.requires_grad_(name.startswith(('reg_onset_gru.', 'reg_onset_fc.',
                                                  'frame_gru.', 'frame_fc.')))
    optimizer = torch.optim.Adam(model.parameters(), lr=1e-5)
    target = TargetProcessor()
    deadline = time.monotonic()+seconds
    with zipfile.ZipFile(directory/'annotation.zip') as labels, \
            zipfile.ZipFile(directory/'audio_mono-mic.zip') as audio:
        keys, _ = split(labels.namelist())
        rng.shuffle(keys)
        for step in range(1, steps+1):
            xs, ys = [], []
            for j in range(batch_size):
                key = keys[((step-1)*batch_size+j) % len(keys)]
                y, notes = example(audio, labels, key)
                i = rng.randrange(max(1, len(y)-160000+1))
                xs.append(np.pad(y[i:i+160000], (0, max(0, 160000-len(y)))))
                ys.append(target.process_notes(i/16000, notes))
            batch = {k: torch.tensor(np.stack([v[k] for v in ys]), dtype=torch.float32,
                                     device=device) for k in ys[0]}
            optimizer.zero_grad(set_to_none=True)
            pred = model(torch.tensor(np.stack(xs), device=device))
            loss = regress_onset_offset_frame_velocity_bce(model, pred, batch)
            if not torch.isfinite(loss):
                raise ValueError('Invalid loss')
            loss.backward()
            optimizer.step()
            print(step, float(loss.detach()), flush=True)
            if time.monotonic() >= deadline:
                break
    with output.open('xb') as stream:
        torch.save(dict(model=model.state_dict(), step=step), stream)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ('directory', 'weights', 'output'):
        parser.add_argument(key, type=Path)
    parser.add_argument('--steps', type=int, default=25)
    parser.add_argument('--seconds', type=int, default=175)
    parser.add_argument('--full', action='store_true',
                        help='Update the entire model with batches of four (requires more memory)')
    train(**vars(parser.parse_args()))
