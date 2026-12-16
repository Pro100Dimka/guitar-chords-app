"""Dev-only continuous separator for an Android import with a fast student model."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import time

import numpy as np

from mobile_score import (_filters, _inference_ms, _outputs, _resample_blocks,
                          _RESAMPLE_BLOCK, _tensor)
from separate import N, RATE, add_spectrum, render_stems


def decoded_frames(folder, rate, model, stride):
    """Yield real stereo frames from the growing PCM file, reflecting only at EOF."""
    pcm = folder/'mix.f32'
    converted = folder/'student.f32'
    if rate != RATE:
        radius, bank = _filters(rate, RATE)
        converted.touch(exist_ok=False)
    start = filled = 0
    while model.decoding():
        available = pcm.stat().st_size//8
        # One extra sample distinguishes a non-final block from an exact EOF.
        if rate == RATE:
            needed = start+N+1
        else:
            stop = ((start+N)//_RESAMPLE_BLOCK+1)*_RESAMPLE_BLOCK
            needed = (stop-1)*rate//RATE + radius + 1
        if available < needed:
            time.sleep(.015)
            continue
        if rate == RATE:
            chunk = np.memmap(pcm, 'f', 'r', offset=start*8, shape=(N, 2))
        else:
            raw = np.memmap(pcm, 'f', 'r', shape=(needed, 2))
            # Grow the mapping in the job directory. Reuse each converted
            # sample for overlap, cleanup, and spatial analysis.
            mix = np.memmap(converted, 'f', 'r+', shape=(stop, 2))
            _resample_blocks(raw, rate, RATE, mix, filled, radius, bank)
            filled = stop
            chunk = mix[start:start+N]
        yield start, chunk, False
        start += stride

    model.awaitDecoded()
    original = np.memmap(pcm, 'f', 'r').reshape(-1, 2)
    model.progress(f"Student observed EOF samples={len(original)} rate={rate} next={start}")
    if rate == RATE:
        mix = original
    else:
        size = (len(original)*RATE+rate-1)//rate
        if size < filled:
            raise ValueError("Decoder truncated a previously published block")
        mix = np.memmap(converted, 'f', 'r+', shape=(size, 2))
        _resample_blocks(original, rate, RATE, mix, filled, radius, bank)
    while start < len(mix):
        last = start+N >= len(mix)
        yield start, mix[start:start+N], last
        if last:
            return
        start += stride
    raise ValueError("Missing final audio block")


def render_during_decode(folder, rate, model, lib):
    stride = lib.stems_stride()
    intervals = []
    elapsed = dict(input=0., synthesis=0., write=0.)

    def chunks():
        inputs = [_tensor(folder, model, 'input', 2, N)]
        outputs = [_outputs(folder, model)]
        if model.canContinueParallel() and model.reserveSlot():
            inputs.append(_tensor(folder, model, 'input1', 2, N))
            outputs.append(_outputs(folder, model, '1'))
        model.progress(f"Student buffers={len(inputs)}")
        blocks = decoded_frames(folder, rate, model, stride)

        def predict(slot):
            i, frames, last = next(blocks)
            source = inputs[slot]
            prepare = time.monotonic()
            source[:, :len(frames)] = frames.T
            source[:, len(frames):] = 0
            start = time.monotonic()
            elapsed['input'] += start-prepare
            if len(inputs) == 1:
                model.predict()
            else:
                model.predictSlot(slot)
            intervals.append((start, time.monotonic()))
            return i, frames, last

        # A single prediction can overlap synthesis of the previous block.
        # The generator is advanced by only one worker at a time. Always join
        # that worker before close() releases the host's mapped tensors.
        with closing(blocks), ThreadPoolExecutor(2) as pool, ThreadPoolExecutor(1) as worker:
            pending = None
            slot = 0
            while True:
                i, frames, last = pending.result() if pending is not None else predict(slot)
                wave, spectrum = outputs[slot]
                following = (slot+1) % len(inputs)
                pending = (worker.submit(predict, following)
                           if not last and len(inputs) > 1 and model.canContinueParallel() else None)
                synthesis = time.monotonic()
                add_spectrum(wave, spectrum, pool, lib)
                ready = time.monotonic()
                elapsed['synthesis'] += ready-synthesis
                yield i, frames, wave, last
                elapsed['write'] += time.monotonic()-ready
                model.progress(f"Student processed through {i+len(frames)}")
                if last:
                    return
                slot = following

    model.progress("Student streaming")
    try:
        model.start()
        model.progress("Student session ready")
        with closing(chunks()) as blocks:
            count, active = render_stems(lib, folder, blocks)
    finally:
        model.close()
    original = np.memmap(folder/'mix.f32', 'f', 'r').reshape(-1, 2)
    mix = original if rate == RATE else np.memmap(folder/'student.f32', 'f', 'r').reshape(-1, 2)
    if count != len(mix):
        raise ValueError("Incomplete separation")
    model.progress("Student " + " ".join(f"{k}_ms={round(v*1000)}" for k, v in elapsed.items()))
    model.progress(f"Student inference_ms={_inference_ms(intervals)} windows={len(intervals)} workers=1")
    return original, mix, active
