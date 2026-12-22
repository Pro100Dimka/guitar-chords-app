"""Desktop transcription. Guitab owns the guitar notes, positions and rhythm."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from xml.etree import ElementTree as ET

import soundfile as sf
import torch
from huggingface_hub import hf_hub_download
from metrical_score import build_score, playback_grid, timeline
from pulse import PPQ
from score_xml import HEADER
from third_party.guitab import tab
from third_party.guitab.device import pick_device
from third_party.guitab.gp5 import parse_measures
from third_party.guitab.guitar import OPEN_PITCH, STRINGS
from third_party.guitab.inference import transcribe_file

REVISION = "883d88c9f134ca8a0db3659fc26656fd027407eb"


def weight(name):
    from huggingface_hub.errors import LocalEntryNotFoundError

    try:
        return hf_hub_download(
            "danmor/guitab", name, revision=REVISION, local_files_only=True
        )
    except LocalEntryNotFoundError:
        return hf_hub_download("danmor/guitab", name, revision=REVISION)


def song_clock(song, device):
    from guitar_attack_preview import read
    from tonal_context import context

    tab.BEAT_ONNX = Path(weight("beat_this_small0_int8.onnx"))
    beats, downbeats = tab.detect_beats(song, device)
    if len(beats) < 2:
        raise ValueError("Guitab не определил пульс записи")
    clock = tab.BeatGrid(beats, downbeats)
    tonal = context(read(song, None))
    return SimpleNamespace(
        ticks=clock.beats,
        count=clock.num_beats,
        phase=clock.origin,
        key=tonal.key if tonal else 0,
    )


def xml_events(notes, clock):
    """Convert the same measures Guitab writes to GP5, restoring silent bars."""
    tokens = tab.notes_to_tokens(notes, clock)
    if not tokens:
        return []
    measures, _ = parse_measures(tokens)
    width = clock.num_beats * tab.TICKS_PER_BEAT
    first = min(clock.ticks(n["onset"], 240) for n in notes)
    tick = (first // width) * clock.num_beats * PPQ
    events = []
    previous = {}
    for measure in measures:
        for wait, chord, _ in measure:
            length = wait * PPQ // tab.TICKS_PER_BEAT
            for string, fret, tied in chord or ():
                if tied:
                    # GP ties refer to the last note on this string. Intervening
                    # strokes may only mention other strings of the chord.
                    event = previous[string, fret]
                    event["ticks"] = tick + length - event["tick"]
                else:
                    event = {
                        "tick": tick,
                        "ticks": length,
                        "string": string,
                        "fret": fret,
                        "midi": OPEN_PITCH[string] + fret,
                    }
                    events.append(event)
                previous[string, fret] = event
            tick += length
    return events


def guitars(stereo, device):
    from lead_mask import load_separator, split_roles

    roles = split_roles(stereo, *load_separator(), native_rate=True)
    checkpoint = weight("guitab_e25.safetensors")
    tracks = []
    with TemporaryDirectory(prefix="freetune-guitab-") as folder:
        for name, wave in zip(("Rhythm Guitar", "Lead Guitar"), roles.T, strict=True):
            path = Path(folder) / (name + ".wav")
            sf.write(path, wave, 44100, subtype="FLOAT")
            notes = transcribe_file(checkpoint, path, device)
            print(f"{name} — {len(notes)}")
            if notes:
                tracks.append(
                    (
                        {
                            "role": name,
                            "tuning": [OPEN_PITCH[s] for s in STRINGS],
                            "capo": 0,
                        },
                        notes,
                    )
                )
    return tracks


def export(song, dest, splitter, *, band):
    torch.set_num_threads(2)
    device = str(pick_device())
    with ThreadPoolExecutor(3) as pool:
        bus = pool.submit(splitter, song, band, band)
        ctx = song_clock(song, device)
        if band:
            from bass_score import arrange as arrange_bass
            from direct_band import (
                append_band,
                arrange_band,
                percussion,
                song_drums,
                transcribe_bass,
            )
            from direct_voice import analyse, finish_analysis

            raw, voice, drums, bass = bus.result()
            drum_task = pool.submit(percussion, drums, include_decay=True)
            singing = pool.submit(analyse, voice, song)
            bass_task = pool.submit(transcribe_bass, bass)
        else:
            raw = bus.result()
        tracks = guitars(raw, device)
        duration = len(raw) / 44100
        axis, _ = timeline(ctx, duration)
        origin = min(0.0, float(axis[0]))
        if band:
            origin, (grid, events, hits) = arrange_band(
                finish_analysis(singing.result()),
                drum_task.result(),
                ctx,
                duration,
                origin,
                include_toms=True,
            )
            bass_notes = bass_task.result()
            bass_part = arrange_bass(bass_notes, grid) if bass_notes else None

    axis, _ = timeline(ctx, duration, origin)
    played, _ = playback_grid(axis, ctx.count)
    clock = tab.BeatGrid(played, played[:: ctx.count])
    clock.num_beats = ctx.count
    written = [(setup, xml_events(notes, clock)) for setup, notes in tracks]
    if not written:
        raise ValueError("Guitab не обнаружил гитарных нот")
    root = build_score(song.stem, ctx, duration, written, origin=origin, quantized=True)
    if band:
        append_band(
            root, grid, events, song_drums(grid, hits), gp6=True, bass=bass_part
        )
    output = dest / (song.stem + ".xml")
    data = HEADER + ET.tostring(root, encoding="utf-8")
    dest.mkdir(parents=True, exist_ok=False)
    output.write_bytes(data)
    return output
