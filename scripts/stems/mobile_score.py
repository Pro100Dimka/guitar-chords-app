"""Mobile adapter. PCM and model frames never cross the React Native bridge."""
import json
import math
import sys
import time
import ctypes as ct
from pathlib import Path
from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache

import numpy as np
from fretboard import STANDARD
from score import decode_score, PPQ
from separate import export, library, add_spectrum, read_stem, N, RATE


def tablature(score):
    clock = score['clock']
    if not clock:
        return None
    num, den = clock['meter']
    scale = 24 / PPQ
    grid = []
    # The shared clock can extrapolate one beat before the file starts.
    # FreeTune requires nonnegative source times and contiguous bars.
    if clock['bars'][0]['beats'][1] <= 0:
        return None
    for bar in clock['bars']:
        beats = [max(0., t) for t in bar['beats']]
        if den == 8:
            beats = [a+(b-a)*j/3 for a,b in zip(beats, beats[1:]) for j in range(3)] + [beats[-1]]
        row = dict(tick=bar['tick']*scale, numerator=num, denominator=den, beats=beats)
        if bar['pickup']:
            row['pickup'] = True
        grid.append(row)
    parts = []
    for track in score['tracks']:
        setup = track['setup']
        notes = []
        for n in track['notes']:
            note = dict(string=6-n['string'], fret=n['fret'], tick=n['tick']*scale,
                        duration=n['ticks']*scale, attackSeconds=n['start'],
                        soundingSeconds=n['end']-n['start'],
                        attackKind='picking' if n['kind']=='simultaneous' else n['kind'])
            if 'accent' in n:
                note['accent'] = n['accent']
            if 'letRing' in n['techniques']:
                note['techniques'] = ['letRing']
            elif 'palmMute' in n['techniques']:
                note['techniques'] = ['palmMute']
            notes.append(note)
        if not notes:
            continue
        chords = [dict(tick=(bar['tick']+at)*scale, name=name)
                  for bar, row in zip(clock['bars'], track['bars']) for at,name in row['chords']]
        parts.append(dict(version=3, tempo=clock['bpm'], sourceTempo=clock['bpm'],
                          beatsPerBar=num, beatUnit=den, grid=grid, barCount=len(grid),
                          audioOffset=grid[0]['beats'][0], notes=notes, chords=chords,
                          tuning=[v+setup['capo'] for v in setup['tuning']], capo=setup['capo']))
    if not parts:
        return None
    if score.get('drums'):
        # FreeTune's six-row editor uses the top row for crash and ride.
        hits = [dict(string=min(h['lane'], 5), fret=int(h['lane'] == 6), tick=h['tick']*scale,
                     duration=h['ticks']*scale, attackSeconds=h['start'],
                     velocity=h['velocity']) for h in score['drums']]
        parts.append(dict(version=3, tempo=clock['bpm'], sourceTempo=clock['bpm'],
                          beatsPerBar=num, beatUnit=den, grid=grid, barCount=len(grid),
                          audioOffset=grid[0]['beats'][0], notes=hits,
                          instrument='drums', trackName='Ударные'))
    bass = score.get('bass')
    if bass and bass['notes']:
        line = [dict(string=4-n['string'], fret=n['fret'], tick=n['tick']*scale,
                     duration=n['ticks']*scale, velocity=n['velocity'],
                     attackSeconds=n['start'], soundingSeconds=n['end']-n['start'])
                for n in bass['notes']]
        parts.append(dict(version=3, tempo=clock['bpm'], sourceTempo=clock['bpm'],
                          beatsPerBar=num, beatUnit=den, grid=grid, barCount=len(grid),
                          audioOffset=grid[0]['beats'][0], notes=line, tuning=bass['tuning'],
                          instrument='bass', trackName='Бас'))
    if score.get('vocals'):
        # FreeTune plays the vocal melody with its existing guitar samples.
        # Preserve the selected octave, including low notes in mixed phrases.
        tuning = list(STANDARD)
        tuning[0] = min(tuning[0], min(n['midi'] for n in score['vocals']))
        melody = []
        for n in score['vocals']:
            string = 6-n['string'] if 'string' in n else max(i for i, pitch in enumerate(tuning) if pitch <= n['midi'])
            melody.append(dict(string=string, fret=n['midi']-tuning[string],
                               tick=n['tick']*scale, duration=n['ticks']*scale,
                               velocity=n['velocity']))
            if 'start' in n and 0 <= n['start'] < n['end']:
                melody[-1].update(attackSeconds=n['start'], soundingSeconds=n['end']-n['start'])
        parts.append(dict(version=3, tempo=clock['bpm'], sourceTempo=clock['bpm'],
                          beatsPerBar=num, beatUnit=den, grid=grid, barCount=len(grid),
                          audioOffset=grid[0]['beats'][0], notes=melody,
                          tuning=tuning, trackName='Вокал'))
    if len(parts)>1:
        parts[0]['tracks'] = parts[1:]
    return parts[0]


@lru_cache(maxsize=2)
def _filters(source, target):
    cutoff = .97*min(1., target/source)
    radius = int(np.ceil(16/cutoff))
    taps = np.arange(1-radius, radius+1)
    distance = taps[None, :]-np.arange(1025)[:, None]/1024
    window = np.i0(9*np.sqrt(np.maximum(0., 1-(distance/radius)**2)))
    bank = np.sinc(cutoff*distance)*window
    bank = (bank / bank.sum(axis=1, keepdims=True)).astype('f')
    bank.flags.writeable = False
    return radius, bank


_RESAMPLE_BLOCK = 8192


def resample(x, source, target, lib=None, *, prefix=None):
    """Windowed sinc, stereo and absolute sample zero preserved."""
    if source == target:
        return x
    radius, bank = _filters(source, target)
    out = np.empty(((len(x)*target+source-1)//source, 2), 'f')
    if (lib is not None and source == 44100 and target == 16000
            and 92 <= len(x) <= 900*source and x.shape == (len(x), 2)
            and x.dtype == np.float32 and x.flags.c_contiguous and x.flags.aligned
            and bank.shape == (1025, 92) and bank.flags.c_contiguous):
        fn = lib.stems_resample_16k
        fn.argtypes = [ct.c_void_p, ct.c_size_t, ct.c_void_p, ct.c_void_p, ct.c_size_t]
        fn.restype = ct.c_size_t
        if fn(x.ctypes.data, len(x), bank.ctypes.data, out.ctypes.data, len(out)) != len(out):
            raise ValueError("Incomplete native resampling")
        return out
    first = 0
    if prefix is not None:
        first = len(prefix)
        if first > len(out) or first % _RESAMPLE_BLOCK:
            raise ValueError("Invalid resampled prefix")
        out[:first] = prefix
    _resample_blocks(x, source, target, out, first, radius, bank)
    return out


def _resample_blocks(x, source, target, out, first, radius, bank):
    common = math.gcd(source, target)
    step, period = source//common, target//common
    # A rational resampling phase repeats every period output samples.
    # Filter strided views directly instead of copying a window and a
    # coefficient vector for each sample. Bound work for uncommon rates.
    for i in range(first, len(out), _RESAMPLE_BLOCK):
        block = out[i:i+_RESAMPLE_BLOCK]
        count = min(period, len(block)) if period <= 256 else len(block)
        base, rem = np.divmod(np.arange(i, i+count, dtype='i8')*source, target)
        phase = (rem*1024 + target//2)//target
        start = int(base[0])+1-radius
        end = (i+len(block)-1)*source//target+radius+1
        region = x[max(0,start):min(len(x),end)]
        if start < 0 or end > len(x):
            region = np.pad(region, ((max(0,-start), max(0,end-len(x))), (0,0)), 'reflect')
        windows = np.lib.stride_tricks.sliding_window_view(region, bank.shape[1], axis=0)
        if count == len(block):
            np.einsum('ijk,ik->ij', windows[base-base[0]], bank[phase], out=block)
        else:
            for j, (pos, k) in enumerate(zip(base-base[0], phase)):
                dest = block[j::period]
                np.einsum('ijk,k->ij', windows[pos::step][:len(dest)], bank[k], out=dest)


def _pcm16(audio):
    # Only the native input must be contiguous for the entire track.
    x = np.empty(len(audio), '<i2')
    for start in range(0, len(audio), 65536):
        block = audio[start:start+65536]*32768
        np.rint(block, out=block)
        np.clip(block, -32768, 32767, out=x[start:start+65536], casting='unsafe')
    return x


def observe(lib, audio, pitch):
    x = _pcm16(audio)
    width = (2, 177, 128)[int(pitch)]
    data = np.empty((len(x)//150+256)*width, 'f')
    fn = lib.stem_features
    fn.argtypes = [ct.c_int, ct.c_void_p, ct.c_size_t, ct.c_void_p, ct.c_size_t]
    fn.restype = ct.c_size_t
    size = fn(pitch, x.ctypes.data, len(x), data.ctypes.data, data.size)
    if not size or size % width:
        raise ValueError('Invalid native feature output')
    return data[:size].reshape(-1, width)


def beat_windows(features, block, predict, beat, downbeat):
    # Identical padding and overlap priority to beat_model.rs.
    count = len(features)
    starts = list(range(-6, count-6, 1488))
    if count > 1488:
        starts[-1] = count-1494
    logits = np.full((count, 2), -np.inf, 'f')
    for start in reversed(starts):
        a, b = max(start, 0), min(count, start+1500)
        block.fill(0)
        block[a-start:b-start] = features[a:b]
        predict()
        a, b = max(start+6, 0), min(count, start+1494)
        logits[a:b, 0] = beat[a-start:b-start]
        logits[a:b, 1] = downbeat[a-start:b-start]
    if not np.isfinite(logits).all():
        raise ValueError("Incomplete beat predictions")
    return logits


def _inference_ms(intervals):
    """Wall time spent inside at least one prediction, excluding idle gaps."""
    total = end = 0.
    for start, stop in sorted(intervals):
        total += max(0., stop - max(start, end))
        end = max(end, stop)
    return round(1000 * total)


def _predictions(x, stride, model, sources, buffers, workers=1, intervals=None):
    """Share the network, never input or output tensors. Commit in time order."""
    from collections import deque

    def predict(i, slot):
        block = x[i:i+N]
        source = sources[slot]
        source[:, :len(block)] = block.T
        source[:, len(block):] = 0
        started = time.monotonic()
        if len(buffers) == 1:
            model.predict()
        else:
            model.predictSlot(slot)
        if intervals is not None:
            intervals.append((started, time.monotonic()))

    if len(buffers) == 1:
        for i in range(0, len(x), stride):
            predict(i, 0)
            yield i, buffers[0]
            if i+N >= len(x):
                break
        return

    # Reuse each slot only when the consumer has finished overlap-add.
    # Drain all in-flight runs before the host closes its session, even
    # when rendering fails, the user cancels, or a later window fails.
    pending = deque()
    limit = len(buffers)
    next_start = 0
    with ThreadPoolExecutor(workers) as pool:
        for slot in range(limit):
            if next_start is None:
                break
            pending.append((next_start, slot, pool.submit(predict, next_start, slot)))
            next_start = next_start+stride if next_start+N < len(x) else None
        while pending:
            i, slot, job = pending.popleft()
            job.result()
            yield i, buffers[slot]
            if next_start is None:
                continue
            if workers > 1 and limit > 1 and not model.canContinueParallel():
                limit = 1
            if len(pending) < limit:
                pending.append((next_start, slot, pool.submit(predict, next_start, slot)))
                next_start = next_start+stride if next_start+N < len(x) else None


def _tensor(folder, model, name, *shape):
    # AndroidStems owns each mapping until the prediction workers exit.
    if hasattr(sys, 'getandroidapilevel'):
        size = math.prod(shape)
        address = model.bufferAddress(name, size * 4)
        if address:
            return np.ctypeslib.as_array((ct.c_float * size).from_address(address)).reshape(shape)
    return np.memmap(folder/name, 'f', 'r+').reshape(shape)


def _outputs(folder, model, suffix=''):
    wave = _tensor(folder, model, 'wave'+suffix, 1, 6, 2, N)
    spectrum = _tensor(folder, model, 'spectrum'+suffix, 12, 2, 2049, 340)
    return wave, spectrum


def _decode_prefix(folder, stride, model, lib, intervals=None, rate=RATE):
    """Start inference on immutable PCM. Only the actual EOF may reflect samples."""
    model.progress("HTDemucs during decode")
    model.start()
    pcm = folder/'mix.f32'
    source = _tensor(folder, model, 'input', 2, N)
    wave, spectrum = _outputs(folder, model)
    ready = []
    converted = None
    filled = 0
    if rate != RATE:
        radius, bank = _filters(rate, RATE)
    # At most four synthesized blocks (~63 MiB), never a second ORT session.
    with ThreadPoolExecutor(2) as pool:
        for i in range(0, 4*stride, stride):
            if not model.decoding():
                break
            available = pcm.stat().st_size // 8
            if rate == RATE:
                if available < i+N:
                    break
                source[:] = np.memmap(pcm, 'f', 'r', offset=i*8, shape=(N, 2)).T
            else:
                # Keep absolute phase and the same block boundaries as the full
                # pass. Wait for the rightmost sinc tap, including lookahead.
                stop = math.ceil((i+N)/_RESAMPLE_BLOCK)*_RESAMPLE_BLOCK
                required = (stop-1)*rate//RATE + radius + 1
                if available < required:
                    break
                if converted is None:
                    limit = math.ceil((3*stride+N)/_RESAMPLE_BLOCK)*_RESAMPLE_BLOCK
                    converted = np.empty((limit, 2), 'f')
                x = np.memmap(pcm, 'f', 'r', shape=(required, 2))
                _resample_blocks(x, rate, RATE, converted[:stop], filled, radius, bank)
                filled = stop
                source[:] = converted[i:i+N].T
            started = time.monotonic()
            model.predict()
            if intervals is not None:
                intervals.append((started, time.monotonic()))
            add_spectrum(wave, spectrum, pool, lib)
            ready.append(wave.copy())
            model.progress(f"Decoded prefix: {i+N}")
    model.awaitDecoded()
    return ready, converted[:filled] if filled else None


def mono(x):
    """Downmix stereo for analysis, retaining the louder side in anti-phase."""
    avg = np.add(x[:, 0], x[:, 1])
    avg *= .5
    # Accumulate without a song-sized squared stereo copy.
    power = np.einsum("ij,ij->j", x, x, dtype=np.float64)
    energy = np.einsum("i,i->", avg, avg, dtype=np.float64)
    return x[:, np.argmax(power)].copy() if energy < .2*power.mean() else avg


def _pitch_frames(lib, guitars, parallel):
    # Each call owns a NoteAnalyzer. Keep the order of the stereo tracks
    # even if the second prediction finishes first.
    if not parallel or len(guitars) < 2:
        for audio in guitars:
            yield observe(lib, audio, True)
        return
    with ThreadPoolExecutor(2) as pool:
        yield from pool.map(lambda audio: observe(lib, audio, True), guitars)


def vocal_part(audio, score, analysis=None):
    if audio is None or not score.get("clock") or abs(len(audio)-16000*score["duration"]) > 2:
        return
    import vocal_score
    from performance_passes import finger
    events = vocal_score.quantize(score["clock"], *(analysis or vocal_score.analyse_cpu(audio)), performance=True)
    if events:
        vocal_score.refine_intonation(events, audio, score["clock"], score["tracks"])
        vocal_score.guitar_register(events)
        finger(events)
        score["vocals"] = events


def recognize(folder, rate, model, streaming=False, *, early_renderer=None):
    # Record consecutive wall-time spans. Background work such as beat
    # inference contributes only its uncovered tail to the wait stage.
    started = time.monotonic()
    stages = {}
    elapsed_ms = 0

    def mark(name):
        nonlocal elapsed_ms
        now = round(1000 * (time.monotonic() - started))
        stages[name] = now - elapsed_ms
        elapsed_ms = now

    folder = Path(folder)
    lib = library()
    stride = lib.stems_stride()
    intervals = []
    rendered = None
    if streaming and early_renderer is not None:
        original, mix, rendered = early_renderer(folder, rate, model, lib)
    else:
        ready, prefix = _decode_prefix(folder, stride, model, lib, intervals, rate) if streaming else ([], None)
        original = np.memmap(folder/'mix.f32', 'f', 'r').reshape(-1, 2)
        mix = resample(original, rate, RATE, prefix=prefix)
        del prefix
    audio_ms = round(1000*len(mix)/RATE)
    windows = 1 + (max(0, len(mix)-N)+stride-1)//stride
    # Work units, not an elapsed-time estimate. The host counts decode separately.
    # Session setup, inference windows, cleanup, split, beats, pitches, notation.
    total = windows + 6
    model.completed(0., total)

    def blocks(x, stride):
        nonlocal beat_job
        model.progress("HTDemucs")
        try:
            if not streaming:
                model.start()
            model.completed(1., total)
            offset = len(ready) * stride
            for j in range(len(ready)):
                yield j*stride, ready.pop(0)
                model.completed(2.+j, total)
            remaining = windows - offset//stride
            if sys.platform == 'ios':
                source, outputs = model.slotBuffers(0)
            else:
                source = _tensor(folder, model, 'input', 2, N)
                outputs = _outputs(folder, model)
            sources, buffers = [source], [outputs]
            workers = 1
            if remaining > 1 and (sys.platform == 'ios' or hasattr(sys, 'getandroidapilevel')):
                workers = min(remaining, model.parallelWindows())
                for slot in range(1, max(2, workers)):
                    if not model.reserveSlot():
                        break
                    if sys.platform == 'ios':
                        src, outputs = model.slotBuffers(slot)
                    else:
                        src = _tensor(folder, model, f'input{slot}', 2, N)
                        outputs = _outputs(folder, model, str(slot))
                    sources.append(src)
                    buffers.append(outputs)
                workers = min(workers, len(buffers))
            # Concurrent separator windows leave less wall time to hide
            # the independent Rust beat network. Android only prepares mels.
            # The independent beat network can cost over half the separator
            # time. Start it after the first third, once memory use is known.
            lead = windows // 3 if android else 2 * windows // 3
            with ThreadPoolExecutor(2) as pool:
                tail = x[offset:] if remaining else x[:0]
                with closing(_predictions(tail, stride, model, sources, buffers, workers, intervals)) as predictions:
                    for i, (wave, spectrum) in predictions:
                        i += offset
                        add_spectrum(wave, spectrum, pool, lib)
                        yield i, wave
                        model.completed(2.+i//stride, total)
                        model.progress(f"Separated {min(len(x), i+N)}/{len(x)}")
                        # Check headroom after the separator has allocated its
                        # workspaces.
                        if (windows >= 3 and (width > 1 or not android) and
                                i//stride + 1 == windows - lead and
                                model.canContinueParallel()):
                            beat_job = worker.submit(prepare_rhythm)
        finally:
            model.close()
        model.progress(f"HTDemucs inference_ms={_inference_ms(intervals)} windows={len(intervals)} workers={workers}")
        start_rhythm()

    def start_rhythm():
        nonlocal beat_job
        mark('separation')
        if beat_job is None:
            beat_job = worker.submit(prepare_rhythm)
        # Android reuses the host session and tensors. Only the independent
        # feature extraction can run before close(). Rust returns logits directly.
        if android:
            beat_job = worker.submit(android_beats, beat_job)
        model.progress("Cleaning and splitting guitars")

    def optional(name):
        path = folder/name
        return mono(resample(read_stem(path), RATE, 16000, lib)) if path.exists() else None

    def prepare_voice():
        import vocal_score
        audio = optional("Вокал.wav")
        return vocal_score.analyse_cpu(audio) if audio is not None else None

    def rhythm_stems():
        return optional("Ударные.wav"), optional("Бас.wav")

    android = hasattr(sys, "getandroidapilevel")

    def prepare_rhythm():
        rhythm = mono(resample(original, rate, 16000, lib))
        return rhythm, observe(lib, rhythm, 2 if android else False)

    def android_beats(job):
        rhythm, features = job.result()
        try:
            model.startBeats()
            block = np.memmap(folder/'mel', 'f', 'r+').reshape(1500, 128)
            outputs = [np.memmap(folder/p, 'f', 'r') for p in ('beats', 'downbeats')]
            return rhythm, beat_windows(features, block, model.predictBeats, *outputs)
        finally:
            model.close()

    beat_job = None
    backing = None
    with ThreadPoolExecutor(1) as worker:
        from cleanup import mobile_workers
        # Only parallelize independent FFT blocks once the separator is closed.
        # Keep room for the concurrent beat detector and apply results in order.
        width = model.cleanupWorkers() if sys.platform == "ios" or android else 1
        token = mobile_workers.set(width)
        try:
            def cleaned():
                nonlocal backing
                mark('cleanup')
                model.completed(windows+2., total)
                model.progress("Guitar cleanup complete")
                # Drum and bass WAVs are immutable by now. Queue them behind
                # beat inference while spatial splitting still owns the CPU.
                if width > 1 and model.canContinueParallel():
                    backing = worker.submit(rhythm_stems)

            if rendered is None:
                export(mix, folder, blocks, diagnostics=False, on_cleaned=cleaned,
                       allow_prefetch=model.canContinueParallel)
            else:
                from profiles import observe as panorama
                from separate import refine
                model.completed(windows+1., total)
                start_rhythm()
                refine(lib, mix, panorama(mix), folder, rendered, on_cleaned=cleaned, diagnostics=False)
        finally:
            mobile_workers.reset(token)
        # The rhythm worker reads original, never the resampled separator mix.
        del mix
        mark('split')
        model.completed(windows+3., total)
        paths = sorted(folder.glob("Гитар*.wav"))
        model.progress(f"Guitar parts: {len(paths)}")
        if not paths:
            raise ValueError("No guitar detected")
        model.progress("Basic Pitch")
        stereo = [resample(read_stem(p), RATE, 16000, lib) for p in paths]
        guitars = [mono(x) for x in stereo]
        # Reuse the beat worker after its model exits. Only one full-rate
        # stem is decoded at once, and constrained devices stay sequential.
        if backing is None and model.canContinueParallel():
            backing = worker.submit(rhythm_stems)
        # Recheck pressure after loading the tracks. Reserve a worker for rhythm.
        parallel = len(guitars) > 1 and width >= 3 and model.canContinueParallel()
        frames = []
        with closing(_pitch_frames(lib, guitars, parallel)) as predictions:
            for prediction in predictions:
                frames.append(prediction)
                model.completed(windows+3+len(frames)/len(guitars), total)
        mark('pitch')
        model.progress("Waiting for Beat This")
        rhythm, beats = beat_job.result()
        drums, bass = backing.result() if backing is not None else rhythm_stems()
        if bass is not None:
            import bass_score
            if not bass_score.bass_activity(rhythm, bass, 16000):
                bass = None
        model.completed(windows+5., total)
        # Release the stems and frame inputs as soon as the guitar decoder
        # finishes. On devices with headroom overlap the independent vocal pass.
        mark("rhythm_wait")
        model.progress("Decoding score")
        # The pitch contour does not depend on meter. Only quantization and
        # intonation need the finished guitar score. Reuse the rhythm worker.
        parallel_voice = model.canContinueParallel() and (folder/"Вокал.wav").is_file()
        pending = worker.submit(prepare_voice) if parallel_voice else None
        score = decode_score(rhythm, drums, bass, guitars, beats, frames,
                             stereo_parts=stereo, mobile=True)
        from performance_passes import guitar_accents
        for track, channel in zip(score.get("tracks", []), guitars):
            guitar_accents(track["notes"], channel)
        del stereo, guitars, frames, rhythm, beats, backing, beat_job, original
        if bass is not None and score.get("clock"):
            score["bass"] = bass_score.arrange(bass_score.detect(bass), score["clock"])
        del bass
        import drum_score
        drum_score.attach(score, drums, folder/"Ударные.wav", performance=True)
        if pending:
            analysis = pending.result()
            if analysis:
                vocal_part(analysis[-1], score, analysis)
        else:
            vocal_part(optional("Вокал.wav"), score)
    tab = tablature(score)
    if not tab:
        raise ValueError("No score")
    grid = tab['grid']
    times = [b for row in grid for b in row['beats'][:-1]]+[grid[-1]['beats'][-1]]
    unit = 96/tab['beatUnit']
    labels = tab['chords']
    segments = []
    for i, label in enumerate(labels):
        start = times[round(label['tick']/unit)]
        end = min(score['duration'], times[round(labels[i+1]['tick']/unit)]
                  if i+1 < len(labels) else times[-1])
        if start < end:
            segments.append(dict(start=start, end=end, chord=label['name'], confidence=0.))
    result = json.dumps(dict(engine="chroma-v2", duration=score['duration'],
                             segments=segments, tempo=tab['tempo'], stemScore=tab),
                        allow_nan=False, separators=(',', ':'), default=lambda v: v.item())
    mark('score')
    model.progress(f"Stages total_ms={elapsed_ms} audio_ms={audio_ms} "
                   + " ".join(f"{name}_ms={ms}" for name, ms in stages.items()))
    model.progress("Score ready")
    model.completed(float(total), total)
    return result
