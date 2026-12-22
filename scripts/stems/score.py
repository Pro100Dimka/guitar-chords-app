"""PC transcription of already separated guitar stems. No score input."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import tempfile
import wave

import numpy as np

from fretboard import candidates, choose_positions, distinct_attacks, hand, RATE
from phrases import cross_partials, review_phrases, review_picked_pairs
from pulse import evidence, clock, PPQ
from notation import articulation, notate, NAMES


def decode_score(mix, drums, bass, guitars, beats, heads, *, stereo_parts=None, mobile=False,
                 event_review=None):
    duration = len(mix)/RATE
    features = evidence(beats, mix, drums, bass, guitars)
    active = np.flatnonzero(abs(mix) > .01*abs(mix).max())
    first = float(active[0])/RATE if len(active) else 0.
    # Only desktop exports the preliminary grid. On mobile it is needed
    # solely as a fallback if the grid informed by attacks fails.
    initial = None if mobile else clock(features, duration, first)
    tracks, attacks = [], []
    if stereo_parts is None:
        stereo_parts = [None]*len(guitars)
    for x, frames, channels in zip(guitars, heads, stereo_parts, strict=True):
        events = candidates(x, frames, channels)
        if event_review is not None:
            events = event_review(len(tracks), frames, events)
        setup, alternatives, notes = choose_positions(events, frames)
        notes = distinct_attacks(notes, x, frames)
        attacks.extend(notes)
        tracks.append(dict(setup=setup, alternatives=alternatives,
                           candidates=len(events), notes=notes))
    # A quiet noise bed alone must not create empty lead-in bars. Keep
    # actual rhythm-section pickups and every confirmed guitar attack.
    origin = first
    if attacks:
        onset = min(n["start"] for n in attacks)
        origin = min(first, onset)
        before = beats[:max(0,round((onset-.12)*50)), 0]
        if len(before) and np.count_nonzero(before > 1.) < 2:
            origin = onset
            for channel in (bass, drums):
                if channel is not None:
                    peaks = np.flatnonzero(abs(channel) > .04*abs(channel).max())
                    if len(peaks):
                        origin = min(origin, float(peaks[0])/RATE)
    # normalizeTablature accepts measured scores up to 300 quarter notes/min.
    max_bpm = 300 if mobile else None
    final = clock(features, duration, origin, attacks, max_bpm=max_bpm)
    if mobile and not final:
        initial = clock(features, duration, first, max_bpm=max_bpm)
    grid = final or initial
    for x, frames, track in zip(guitars, heads, tracks):
        notes = review_phrases(x, frames, track["notes"], grid)
        track["notes"] = review_picked_pairs(x, notes, frames)
    cross_partials(guitars, tracks)
    if mobile:
        from fretboard import follow_strings
        starts = np.sort([n["start"] for t in tracks for n in t["notes"]])
        for track, stereo in zip(tracks, stereo_parts):
            if stereo is not None:
                follow_strings(track["notes"], stereo, starts, duration)
    if mobile and len(tracks) == 2:
        from performance_passes import route_phrases
        route_phrases(tracks, guitars)
    for x, track in zip(guitars, tracks):
        notes = track["notes"]
        articulation(x, notes, mobile=mobile)
        if grid:
            track["bars"] = notate(notes, grid, x)
    return dict(version=1, duration=duration, ppq=PPQ, initialClock=initial,
                clock=grid, tracks=tracks)


def validate(score):
    clock = score["clock"]
    if clock:
        previous = None
        for bar in clock["bars"]:
            if (len(bar["beats"]) < 2 or any(a >= b for a,b in zip(bar["beats"], bar["beats"][1:]))
                    or previous is not None and bar["beats"][0] != previous):
                raise ValueError("Discontinuous beat clock")
            previous = bar["beats"][-1]
    for track in score["tracks"]:
        setup = track["setup"]
        ends, written = {}, {}
        active = {}
        for n in track["notes"]:
            s = n["string"]
            if (not 1 <= s <= 6 or not 0 <= n["fret"] <= 24-setup["capo"] or
                    setup["tuning"][6-s]+setup["capo"]+n["fret"] != n["midi"]):
                raise ValueError("Invalid fingering")
            if not ends.get(s, 0.) <= n["start"] < n["end"] <= score["duration"]+.001:
                raise ValueError("Conflicting physical string times")
            ends[s] = n["end"]
            active[s] = n
            shape = tuple(active[i]["fret"] if i in active and active[i]["end"] > n["start"]
                          and "tapping?" not in active[i]["techniques"] else -1 for i in range(6,0,-1))
            if not hand(shape):
                raise ValueError("Invalid hand shape")
            if clock:
                if n["tick"] < written.get(s, 0) or n["ticks"] <= 0:
                    raise ValueError("Conflicting written string times")
                written[s] = n["tick"]+n["ticks"]
        if clock:
            totals = [0]*len(track["notes"])
            for bar, content in zip(clock["bars"], track["bars"], strict=True):
                for part in content["notes"]:
                    i = part["id"]
                    if (part["at"]+part["ticks"] > bar["ticks"] or
                            bar["tick"]+part["at"] != track["notes"][i]["tick"]+totals[i]):
                        raise ValueError("Missing or displaced tie")
                    totals[i] += part["ticks"]
            if totals != [n["ticks"] for n in track["notes"]]:
                raise ValueError("Lost note duration")


def play_times(score):
    grid = score["clock"]
    if not grid:
        return lambda seconds: seconds
    beats = [s for bar in grid["bars"] for s in bar["beats"][:-1]]+[grid["bars"][-1]["beats"][-1]]
    ticks = np.arange(len(beats))*grid["pulseTicks"]
    return lambda tick: float(np.interp(tick, ticks, beats))-beats[0]


def render(score, folder):
    # Render from the saved, quantized notes, never from the source audio.
    at = play_times(score)
    grid = score["clock"]
    last = grid["bars"][-1] if grid else None
    length = at(last["tick"]+last["ticks"]) if grid else score["duration"]
    mix = np.zeros(round(length*RATE)+1, 'f')
    for ntrack, track in enumerate(score["tracks"], 1):
        out = np.zeros_like(mix)
        for n in track["notes"]:
            a, b = ((at(n["tick"]), at(n["tick"]+n["ticks"])) if grid
                    else (n["start"], n["end"]))
            if grid and "letRing" in n["techniques"]:
                b = max(b, n["end"]-grid["bars"][0]["beats"][0])
            i, j = max(0, round(a*RATE)), min(len(out), round(b*RATE))
            t = np.arange(j-i)/RATE
            phase = 2*np.pi*440*2**((n["midi"]-69)/12)*t
            tone = np.sin(phase)+.33*np.sin(2*phase)+.12*np.sin(3*phase)
            fade = np.minimum(1, np.minimum(t*400, (len(t)/RATE-t)*100))
            out[i:j] += tone*fade*np.exp(-t*2.3)*n["strength"]
        mix += out
        save_wav(folder/f"Партия {ntrack}.wav", out)
    if len(score["tracks"]) > 1:
        save_wav(folder/"Вместе.wav", mix)


def save_wav(path, audio):
    with wave.open(str(path), "wb") as w:
        w.setparams((1, 2, RATE, 0, "NONE", "NONE"))
        w.writeframes(np.rint(audio*(29000/max(.01,float(abs(audio).max())))).astype("<i2").tobytes())


def view(score, folder):
    grid = score["clock"]
    at = play_times(score)
    page = ['<!doctype html><meta charset="utf-8"><title>FreeTune · Табулатура</title>',
            '<style>body{font:16px system-ui;margin:2em;color:#172620}header{position:sticky;top:0;background:white;padding:.5em}audio{vertical-align:middle}pre{line-height:1.35;font-size:15px;overflow:auto}section{border-top:1px solid #ccc}button{cursor:pointer;padding:.5em}</style>',
            '<header><b>FreeTune · Предварительная партитура</b>']
    if grid:
        page.append(f' · {grid["bpm"]} BPM · {grid["meter"][0]}/{grid["meter"][1]}')
    else:
        page.append(' · Пульс не подтверждён. Показаны времена в секундах.')
    if len(score["tracks"]) > 1:
        page.append('<br>Вместе <audio controls src="Вместе.wav"></audio>')
    for i in range(1,len(score["tracks"])+1):
        page.append(f' Партия {i} <audio controls src="Партия {i}.wav"></audio>')
    page.append('</header><p>Синтез по нотам. Строй и каподастр оценочные. ~ продолжение, T триоль, точка продлевает ноту, ? предположение.</p>')
    for i, track in enumerate(score["tracks"], 1):
        setup = track["setup"]
        tuning = ' '.join(NAMES[n%12]+str(n//12-1) for n in setup["tuning"])
        page.append(f'<h2>Гитара {i} · {tuning} · каподастр {setup["capo"]}</h2>')
        if not grid:
            page.extend(f'<p>{n["start"]:.3f} · {n["string"]} струна · {n["fret"]} лад</p>' for n in track["notes"])
            continue
        for bar, row in zip(grid["bars"],track["bars"]):
            title = "Затакт" if bar["pickup"] else f'Такт {bar["number"]}'
            start = at(bar["tick"])
            page.append(f'<section><button onclick="play({i},{start})">▶ {title}</button> · {bar["bpm"]} BPM')
            events = [(p["at"], p) for p in row["notes"]]
            positions = sorted({t for t,_ in events}|{r[0] for r in row["rests"]}|{c[0] for c in row["chords"]})
            lines = ['Аккорд  ', 'Доля    ']+[f'{j} |     ' for j in range(1,7)]+['Пауза   ']
            strokes = {}
            for pos, part in events:
                n = track["notes"][part["id"]]
                if n["kind"] == "strum" and not part["tieIn"]:
                    strokes.setdefault(pos, []).append(n)
            if strokes:
                lines.append('Бой     ')
            details = []
            for t in positions:
                cells = [dict(row["chords"]).get(t,''), f'{1+t/grid["pulseTicks"]:.2f}']+['-']*6+[
                    next((v for pos,_,v in row["rests"] if pos==t),'')]
                for pos, p in events:
                    if pos != t:
                        continue
                    n = track["notes"][p["id"]]
                    cells[n["string"]+1] = ('~' if p["tieIn"] else '')+str(n["fret"])+' '+p["value"]
                    if not p["tieIn"]:
                        details.append(n["pitch"]+' '+' '.join([n["kind"]]+n["techniques"]))
                if strokes:
                    stroke = strokes.get(t, [])
                    directions = {n.get("direction") for n in stroke}
                    arrow = '↓' if directions == {'down'} else '↑' if directions == {'up'} else '•'
                    cells.append(arrow if stroke else '')
                for j,c in enumerate(cells):
                    lines[j] += c.ljust(11,'-' if 2<=j<=7 else ' ')
            page.append('<pre>'+'\n'.join(lines)+'</pre><p>'+' · '.join(details)+'</p></section>')
    page.append("""<script>const players=[...document.querySelectorAll('audio')];
    for(const a of players)a.onplay=()=>players.forEach(b=>{if(a!==b)b.pause()});
    function play(i,t){const a=players[i-(players.length==1?1:0)];a.currentTime=t;a.play()}</script>""")
    (folder/"Табулатура.html").write_text(''.join(page),'utf8')


def _json_scalar(value):
    if isinstance(value, (np.integer, np.floating, np.bool_)):
        return value.item()
    raise TypeError(f"Unexpected score value: {type(value).__name__}")


def save(score, target):
    validate(score)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        if target.suffix.lower() == ".xml":
            if not score["clock"]:
                raise ValueError("Не удалось определить ритм для экспорта MusicXML")
            from score_xml import musicxml
            path = Path(tmp)/"Партитура.xml"
            path.write_bytes(musicxml(score))
            path.rename(target)
            return
        folder = Path(tmp)/'score'
        folder.mkdir()
        path = folder/'Партитура.json'
        path.write_text(json.dumps(score, ensure_ascii=False, allow_nan=False,
                                   default=_json_scalar), 'utf8')
        loaded = json.loads(path.read_text('utf8'))
        validate(loaded)
        if loaded["clock"]:
            from score_midi import midi
            from score_xml import musicxml
            (folder/"Партитура.xml").write_bytes(musicxml(loaded))
            (folder/"Партитура.mid").write_bytes(midi(loaded))
        render(loaded, folder)
        view(loaded, folder)
        folder.rename(target)


def transcribe(song, folder, target, *, decoder=decode_score, include_vocals=False,
               hybrid_vocals=False, before_pitch=None):
    import drum_score
    from observations import feature_binary, observe, pcm
    paths = sorted(folder.glob("Гитар*.wav"))
    if not paths:
        raise ValueError("В папке нет гитарных дорожек")
    binary = feature_binary()
    mix = pcm(song)
    if not RATE <= len(mix) <= RATE*900:
        raise ValueError("Для партитуры нужна запись от 1 секунды до 15 минут")
    def optional(name):
        path = folder/name
        return pcm(path) if path.exists() else None
    with ThreadPoolExecutor(3) as pool:
        beat_job = pool.submit(observe, binary, "beat", mix)
        guitars, channels = zip(*(pcm(p, keep_stereo=True) for p in paths))
        if any(abs(len(x)-len(mix)) > 2 for x in guitars):
            raise ValueError("Длительность партий отличается от исходной записи")
        if before_pitch is not None:
            decoder = before_pitch(decoder, guitars, channels)
        jobs = [pool.submit(observe, binary, "pitch", x) for x in guitars]
        drums = optional("Ударные.wav")
        data = decoder(mix, drums, optional("Бас.wav"), guitars,
                       beat_job.result(), [job.result() for job in jobs], stereo_parts=channels)
    drum_score.attach(data, drums, folder/"Ударные.wav")
    if include_vocals:
        import vocal_score
        vocal_score.attach(data, optional("Вокал.wav"), hybrid=hybrid_vocals)
    save(data, target)
    print("Ноты по партиям", [len(t["notes"]) for t in data["tracks"]], flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("song", type=Path)
    parser.add_argument("folder", type=Path)
    args = parser.parse_args()
    transcribe(args.song, args.folder, args.folder/"Партитура", include_vocals=True)
