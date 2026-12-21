"""Render the guitar parts of a FreeTune MusicXML file with the app's string samples."""

import argparse
import json
import subprocess
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from functools import lru_cache
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from audio_asset_codec import unpack_audio

RATE = 32000


def performances(root):
    # FreeTune writes the conductor's tempo changes only in the first part.
    tempos = {}
    for part in root.findall('part'):
        for index, bar in enumerate(part.findall('measure')):
            sound = bar.find('.//sound[@tempo]')
            if sound is not None:
                tempos.setdefault(index, float(sound.get('tempo')))
    for desc, track in zip(
        root.findall('./part-list/score-part'), root.findall('part'), strict=True
    ):
        if not 25 <= int(desc.findtext('.//midi-program', '0')) <= 32:
            continue
        notes = []
        held = {}
        bpm = 120
        offset = 0
        div = 1
        for index, measure in enumerate(track.findall('measure')):
            cursor = 0
            end = 0
            muted = set()
            bpm = tempos.get(index, bpm)
            div = int(measure.findtext('attributes/divisions', div))
            scale = 60 / bpm / div
            for n in measure:
                if n.findtext('.//words') == 'P.M.':
                    muted.add(cursor)
                length = int(n.findtext('duration', '0'))
                if n.tag == 'backup':
                    cursor -= length
                if n.tag == 'forward':
                    cursor += length
                if n.tag != 'note':
                    continue
                if n.find('chord') is None:
                    at = cursor
                    cursor += length
                end = max(end, cursor)
                if n.find('rest') is not None:
                    continue
                start = offset + at * scale
                stop = start + length * scale
                if n.findtext('notehead') == 'x':
                    if not notes or notes[-1][0] != start:
                        notes.append([start, stop, None, None, False])
                    continue
                pitch = n.find('pitch')
                if pitch is None:
                    continue
                midi = (
                    12 * (int(pitch.findtext('octave')) + 1)
                    + 'C D EF G A B'.index(pitch.findtext('step'))
                    + int(pitch.findtext('alter', '0'))
                )
                string = 6 - int(n.findtext('.//string'))
                key = string, midi
                if n.find('tie[@type="stop"]') is not None:
                    held[key][1] = stop
                else:
                    held[key] = [start, stop, string, midi,
                                 at in muted or n.findtext('play/mute') == 'palm']
                    notes.append(held[key])
            offset += end * scale
        yield sorted(notes, key=lambda x: x[0])


@lru_cache
def recordings():
    bank = json.loads(
        (Path(__file__).resolve().parents[2] / 'assets/guitar-bank.json').read_text('utf8')
    )
    data = []
    for row in bank['samples']:
        raw = subprocess.check_output(
            [
                'ffmpeg',
                '-v',
                'error',
                '-i',
                'pipe:0',
                '-ar',
                str(RATE),
                '-ac',
                '1',
                '-f',
                'f32le',
                '-',
            ],
            input=unpack_audio(row['medium']),
        )
        y = np.frombuffer(raw, '<f4')
        amp = np.abs(y)
        start = max(0, np.argmax(amp > 0.035 * amp.max()) - 80)
        data.append(
            (
                row['mediumMidi'],
                y[start:] / np.sqrt(np.mean(y[start : start + RATE // 4] ** 2) + 1e-9),
            )
        )
    return data


@lru_cache(maxsize=180)
def pluck(string, midi):
    bank = recordings()
    base, sample = min(
        enumerate(bank), key=lambda q: abs(q[1][0] - midi) + abs(q[0] - string) * 2.5
    )[1]
    ratio = 2 ** ((midi - base) / 12)
    return np.interp(np.arange(0, len(sample) - 1, ratio), np.arange(len(sample)), sample).astype(
        'f'
    )


def render(source, target, *, beat_times=None, beats_per_bar=4):
    tracks = list(performances(ET.parse(source).getroot()))
    if beat_times is None:
        length = max(n[1] for tr in tracks for n in tr)
        mix = np.zeros(int((length + 0.5) * RATE), 'f')
    else:
        # Chord studies write one average tempo per bar. Restore the measured
        # within-bar timing for audition, including leading and trailing rests.
        nominal = np.array(beat_times, dtype=float)
        for i in range(0, len(nominal)-1, beats_per_bar):
            j = min(i+beats_per_bar, len(nominal)-1)
            nominal[i:j+1] = np.linspace(beat_times[i], beat_times[j], j-i+1)
        for tr in tracks:
            for note in tr:
                note[:2] = np.interp(note[:2], nominal, beat_times)
        length = beat_times[-1]
        mix = np.zeros(round(length * RATE), 'f')
    rng = np.random.default_rng(2)
    for notes in tracks:
        counts = Counter(n[0] for n in notes)
        for at, stop, string, midi, muted in notes:
            start = round(at * RATE)
            if midi is None:
                y = rng.standard_normal(int(0.065 * RATE)).astype('f')
                y *= np.exp(-np.arange(len(y)) / (RATE * 0.014))
            else:
                tone = pluck(string, midi)
                y = tone[: max(1, round((stop - at) * RATE))].copy()
                if muted:
                    y *= np.exp(-np.arange(len(y)) / (RATE * 0.068))
            fade = min(int(0.018 * RATE), len(y))
            y[-fade:] *= np.linspace(1, 0, fade)
            mix[start : start + len(y)] += y / counts[at] ** 0.48
    if not np.any(mix) or not np.isfinite(mix).all():
        raise ValueError('Invalid preview')
    subprocess.run(
        [
            'ffmpeg',
            '-v',
            'error',
            '-n',
            '-f',
            'f32le',
            '-ar',
            str(RATE),
            '-ac',
            '1',
            '-i',
            'pipe:0',
            '-af',
            'loudnorm=I=-16:TP=-1.5:LRA=9',
            '-ar',
            '44100',
            '-c:a',
            'libmp3lame',
            '-b:a',
            '112k',
            '-metadata',
            'title=' + target.stem,
            '-metadata',
            'artist=FreeTune',
            str(target),
        ],
        input=mix.tobytes(),
        check=True,
    )
    return length, [len(t) for t in tracks]


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('target', type=Path)
    opt = parser.parse_args()
    print(render(opt.source, opt.target))
