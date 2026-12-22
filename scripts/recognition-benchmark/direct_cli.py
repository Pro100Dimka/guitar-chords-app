"""Overlap CPU-only work with GPU source separation."""

import os
import struct
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from time import perf_counter


def predict_block(block, net):
    import separate

    outputs = net.run(None, {"mix": block})
    y = outputs[0]
    if len(outputs) > 1:
        with ThreadPoolExecutor(4) as workers:
            separate.add_spectrum(y, outputs[1], workers, separate.library())
    separate.validate_prediction(y)
    return y[0]


def recover_gaps(block, layers, guitar, residual, net, rate):
    """Cross-check sustained stereo dropouts at two different playback rates."""
    import numpy as np

    width = rate // 5
    n = block.shape[-1]
    size = n // width * width

    def frames(x):
        return x[:, :size].reshape(2, -1, width)

    def power(x):
        return np.mean(x * x, axis=(0, 2))

    other = frames(layers[residual])
    strength = power(other)
    missing = (
        (strength > 0.04 * power(frames(block[0])).max())
        & (power(frames(layers[guitar])) < 0.01 * strength)
        & (np.mean((other[0] - other[1]) ** 2, axis=1) > 0.5 * strength)
    )
    if not np.any(np.convolve(missing, np.ones(5), mode="valid") >= 5):
        return []
    reference = np.maximum(strength, 1e-20)
    for factor in (0.75, 0.8):
        times = np.arange(n) * factor
        shifted = np.empty_like(block)
        for channel in range(2):
            shifted[0, channel] = np.interp(times, np.arange(n), block[0, channel])
        estimate = predict_block(shifted, net)[guitar]
        restored = np.stack(
            [np.interp(np.arange(size), times, ch, right=0) for ch in estimate]
        )
        # Project onto the original residual. Never insert pitch-shifted audio.
        trial = frames(restored)
        shared = np.mean(trial * other, axis=(0, 2))
        missing &= (shared > 0.15 * reference) & (
            shared**2 > 0.5 * reference * power(trial)
        )
        if not missing.any():
            return []
    # Only forward contiguous stretches of the original signal.
    accepted = missing & (np.convolve(missing, [1, 0, 1], mode="same") > 0)
    edges = np.flatnonzero(np.diff(np.r_[False, accepted, False]))
    return [
        (a * width, layers[residual, :, a * width : b * width].T.copy())
        for a, b in edges.reshape(-1, 2)
        if b - a >= 3
    ]


def drum_activity(mix, drums, rate):
    """Reject quiet separator residue before normalizing the drum stem."""
    import numpy as np

    width = max(1, rate // 10)
    count = min(len(mix), len(drums)) // width
    if count < 10:
        return True

    def power(x):
        frames = x[:count*width].reshape(count, -1)
        return np.einsum("ij,ij->i", frames, frames) / frames.shape[1]

    reference = power(mix)
    drum = power(drums)
    ratio = drum / np.maximum(reference, max(1e-12, .01*reference.mean()))
    # Count separate pulses, not one sustained burst. Also accept quiet
    # performances when energy is repeatedly present over a longer passage.
    def occasions(mask):
        last = -3
        total = 0
        for i in np.flatnonzero(mask):
            if i-last >= 3:
                last = i
                total += 1
        return total

    return occasions(ratio >= .01) >= 9 or occasions(ratio >= .001) >= 36


def stems(x, net, labels, *, gaps=None, progress=None):
    import numpy as np
    import separate

    n = separate.N
    slots = [separate.LABELS.index(label) for label in labels]
    out = np.empty((len(labels), len(x), 2), "f")
    count = 1 + int(np.ceil(max(0, len(x) - n) / (n * 0.9)))

    def predict(start):
        block = np.zeros((1, 2, n), "f")
        raw = x[start : start + n]
        block[0, :, : len(raw)] = raw.T
        y = predict_block(block, net)
        if gaps is not None:
            for offset, clip in recover_gaps(
                block,
                y,
                separate.LABELS.index("Гитары"),
                separate.LABELS.index("Прочие звуки"),
                net,
                separate.RATE,
            ):
                if offset < len(raw):
                    gaps.append((start + offset, clip[: len(raw) - offset]))
        return y

    # Only one inference at a time, including shifted gap checks. Crossfade
    # the previous window while the network processes the next one.
    starts = np.linspace(0, max(0, len(x) - n), count, dtype=int)
    end = 0
    with ThreadPoolExecutor(1) as worker:
        pending = worker.submit(predict, starts[0])
        for i, start in enumerate(starts):
            y = pending.result()
            if i + 1 < count:
                pending = worker.submit(predict, starts[i + 1])
            stop = min(start + n, len(x))
            overlap = end - start
            if overlap:
                a = np.linspace(0, 1, overlap, dtype="f")[:, None]
                out[:, start:end] *= 1 - a
            for dst, slot in zip(out, slots, strict=True):
                part = y[slot, :, : stop - start].T
                if overlap:
                    dst[start:end] += a * part[:overlap]
                dst[start + overlap : stop] = part[overlap:]
            end = stop
            if progress is not None:
                progress(i + 1, count)
    # A separator always returns a drum channel, even for solo acoustic
    # music. Only silence the internal buffer, never the mix or other parts.
    if "Ударные" in labels:
        drums = out[labels.index("Ударные")]
        if not drum_activity(x, drums, separate.RATE):
            drums.fill(0)
    if "Бас" in labels:
        from bass_score import bass_activity
        bass = out[labels.index("Бас")]
        if not bass_activity(x, bass, separate.RATE):
            bass.fill(0)
    return out


def write_bus(mode, song, stream):
    """Run only in the source separation environment. Stdout carries binary PCM."""
    from contextlib import redirect_stdout

    with redirect_stdout(sys.stderr):
        import separate

        with ThreadPoolExecutor(1) as worker:
            decoded = worker.submit(separate.decode, song)
            network = separate.session(deterministic=True)
            mix = decoded.result()
        labels = ["Гитары"]
        if mode != "--bus":
            labels.append("Вокал")
        if mode in ("--band", "--band-gaps"):
            labels.extend(["Ударные", "Бас"])
        gaps = [] if mode == "--band-gaps" else None
        layers = stems(mix, network, labels, gaps=gaps)
    if gaps is not None:
        stream.write(struct.pack("<I", len(gaps)))
        for offset, clip in gaps:
            stream.write(struct.pack("<QI", offset, len(clip)))
            stream.write(memoryview(clip).cast("B"))
    stream.write(memoryview(layers[0]).cast("B"))
    for index, layer in enumerate(layers[1:], 1):
        if index == 2:
            stream.write(memoryview(layer).cast("B"))
            continue
        mono = (layer[:, 0] + layer[:, 1]) * 0.5
        stream.write(memoryview(mono.astype("<f4", copy=False)).cast("B"))


def split_guitar(song, with_voice=False, band=False, gaps=None):
    python = Path.home() / ".cache/freetune-stems/venv/Scripts/python.exe"
    script = Path(__file__).resolve()
    mode = "--bus-with-voice" if with_voice else "--bus"
    if band:
        mode = "--band" if gaps is None else "--band-gaps"
    data = subprocess.check_output(
        [str(python), "-X", "utf8", str(script), mode, str(song)], timeout=90
    )
    import numpy as np

    pos = 0
    if mode == "--band-gaps":
        (count,) = struct.unpack_from("<I", data)
        pos = 4
        for _ in range(count):
            offset, length = struct.unpack_from("<QI", data, pos)
            pos += 12
            clip = np.frombuffer(data, "<f4", 2 * length, pos).reshape(-1, 2)
            gaps.append((offset, clip))
            pos += 8 * length
    raw = np.frombuffer(data, "<f4", offset=pos)
    if band:
        n = len(raw) // 6
        return (raw[:2*n].reshape(n, 2), raw[2*n:3*n],
                raw[3*n:5*n].reshape(n, 2), raw[5*n:])
    if with_voice:
        n = len(raw) // 3
        return raw[: 2 * n].reshape(n, 2), raw[2 * n :]
    return raw.reshape(-1, 2)


def main(argv=None, *, splitter=split_guitar, on_score=None):
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("song", type=Path, nargs="?")
    parser.add_argument("dest", type=Path, nargs="?")
    parser.add_argument(
        "--vocals", action="store_true", help="Include vocal guitar, bass and drums"
    )
    original_direct = on_score is None and os.environ.get("FREETUNE_DIRECT_GUITAR") == "direct"
    use_guitab = on_score is None and not original_direct and os.environ.get("FREETUNE_TABGEN") != "1"
    if not use_guitab:
        parser.add_argument("--audio", action="store_true")
        parser.add_argument("--joint-guitars", action="store_true",
                            help="Experimental joint rhythm, lead and bass inference (requires --vocals)")
        parser.add_argument("--joint-double-stops", action="store_true",
                            help="Test two-note lead states with --joint-guitars")
        parser.add_argument("--verify-solo", action="store_true",
                            help="Check lead assignments against CREPE on the separated lead")
        parser.add_argument("--solo-contour", action="store_true",
                            help="Recover independently attacked notes on the verified lead contour")
        parser.add_argument(
            "--check-lead", action="store_true", help="Experimental cross-stem guitar check"
        )
        parser.add_argument(
            "--check-strings",
            action="store_true",
            help="Experimental harmonic verification of weak chord re-attacks",
        )
        parser.add_argument(
            "--lead-mask",
            action="store_true",
            help="Research only: compare simultaneous notes using local lead RoFormer weights",
        )
    args = parser.parse_args(argv)
    if not use_guitab:
        if args.solo_contour and not args.verify_solo:
            parser.error("--solo-contour requires --verify-solo")
        if args.verify_solo and not (args.joint_double_stops and args.lead_mask):
            parser.error("--verify-solo requires --joint-double-stops and --lead-mask")
        if args.joint_double_stops and not args.joint_guitars:
            parser.error("--joint-double-stops requires --joint-guitars")
        if args.joint_guitars and not args.vocals:
            parser.error("--joint-guitars requires --vocals")
    if args.song is None:
        from tkinter.filedialog import askopenfilename

        selected = askopenfilename(title="FreeTune — выберите аудио")
        if not selected:
            return
        args.song = Path(selected)
    if args.dest is None:
        args.dest = args.song.with_name(args.song.stem + " - Direct")
        index = 1
        while args.dest.exists():
            index += 1
            args.dest = args.song.with_name(f"{args.song.stem} - Direct {index}")
    if args.dest.exists():
        raise FileExistsError(args.dest)
    start = perf_counter()
    if use_guitab:
        from direct_guitab import export

        result = export(args.song, args.dest, splitter, band=args.vocals)
        print(result)
        print(f"Guitab E25 — всего {perf_counter() - start:.2f} с")
        return

    # The original Direct pass uses the mask only as evidence for lead notes.
    with ThreadPoolExecutor(3 if args.lead_mask else 2) as pool:
        gaps = []
        bus = pool.submit(splitter, args.song, args.check_lead, args.vocals, gaps)
        from direct_guitar import export_score, load_model, observe, performance, torch
        from guitar_attack_preview import read
        from tabs_preview import recordings
        from tonal_context import context

        torch.set_num_threads(2)
        xml_only = os.environ.get("FREETUNE_EDITOR_XML") == "1"
        samples = pool.submit(recordings) if args.audio and not xml_only else None
        ctx = context(read(args.song, None))
        if ctx is None:
            raise ValueError("Не удалось определить пульс")
        model = load_model()
        # Transfer weights while separation is still running. Inference waits
        # for the bus so the two networks do not compete for activation memory.
        if not bus.done() and torch.cuda.is_available():
            model = model.to("cuda")
        separator = None
        if args.lead_mask:
            from lead_mask import load_separator

            separator = pool.submit(load_separator)
        raw = bus.result()
        split = perf_counter()
        if args.vocals:
            from direct_band import percussion, transcribe_bass

            raw, voice, drums, bass = raw
            drum_task = pool.submit(percussion, drums, include_decay=True)
        elif args.check_lead:
            raw, voice = raw
        if args.vocals:
            from direct_voice import analyse

            singing = pool.submit(analyse, voice, args.song)
            bass_task = pool.submit(transcribe_bass, bass)
        if args.check_lead:
            from misplaced_lead import confirm, follow_tail, scan

            candidate = pool.submit(scan, voice, with_source=True)
        mask = primary = phrases = None
        links = []

        def start_shared(stereo):
            from harmonic_line import LeadProfiles, masked_phrases, select, spans

            nonlocal mask, primary, phrases
            if separator is not None:
                from lead_mask import separate_roles, split_roles

                lead = LeadProfiles(pool)
                mask = pool.submit(
                    separate_roles if original_direct else split_roles,
                    raw, *separator.result(), on_ready=lead.ready
                )
            # Both contours can be traced while the note model is working.
            primary = pool.submit(lambda: select(spans(stereo)))
            if mask is not None:
                phrases = pool.submit(
                    lambda: masked_phrases(
                        mask.result(), links=links, blocks=lead.blocks()
                    )
                )

        obs = observe(raw, model, on_shared=start_shared)
        if not original_direct and mask is not None and args.joint_guitars:
            import numpy as np
            from direct_guitar import attack_evidence, infer

            roles = mask.result()
            device = next(model.parameters()).device.type
            isolated = []
            for wave in roles.T:
                gain = min(.98 / max(abs(wave).max(), 1e-8),
                           .1 / max(wave.std(), obs["stereo"].std() * .25, 1e-8))
                pred = infer(model, wave * gain, device)
                ch = np.column_stack([wave, wave])
                isolated.append({
                    "waveform": wave * gain,
                    "stereo": ch,
                    "attack_evidence": attack_evidence(ch),
                    "frame": pred["frame_output"],
                    "onset": pred["reg_onset_output"],
                    "offset": pred["reg_offset_output"],
                })
            from lead_mask import independent_parts

            if independent_parts(roles, isolated):
                obs.update(sources=isolated, masked=True, role_wave=roles)
                print("Раздельный анализ ритм- и соло-гитары")
        if gaps and "sources" not in obs:
            from direct_guitar import gap_notes

            obs["gap_notes"] = gap_notes(gaps, model)
        if args.vocals:
            obs["singing"] = singing
            obs["percussion"] = drum_task
            obs["bass_task"] = bass_task
            if args.joint_guitars:
                obs["joint_bass"] = bass
                obs["joint_double_stops"] = args.joint_double_stops
                obs["verify_solo"] = args.verify_solo
                obs["solo_contour"] = args.solo_contour
        del model
        if primary is not None:
            obs["primary_task"] = primary
            if mask is not None:
                obs["mask_task"] = mask
                obs["lead_links"] = links
                obs["phrase_task"] = phrases
        separator = None  # Release the model after scheduling any shared-bus work.
        obs["check_strings"] = args.check_strings
        if "sources" in obs and "role_wave" not in obs:
            print("Обнаружены две устойчивые позиции гитар в стерео")
        if args.check_lead:
            proposals, source = candidate.result()
            obs["displaced"] = confirm(obs["stereo"].mean(1), proposals)
            if obs["displaced"]:
                obs["lead_waveform"], idx, valid, obs["vocal_support"] = source
                obs["displaced"] = follow_tail(obs["displaced"], idx, valid)
            print(
                "Дополнительные кандидаты",
                [(round(t, 2), p) for t, _, p, _ in obs["displaced"]],
            )
        notes = perf_counter()
        rendering = None

        def render(out, gestures):
            nonlocal rendering
            if samples is not None:
                rendering = pool.submit(
                    performance, obs, out, args.dest, samples.result(), gestures
                )

        export_score(obs, ctx, args.dest, args.song.stem, on_arranged=render, on_score=on_score)
        finish = perf_counter()
        print(args.dest / (args.song.stem + '.xml') if xml_only else args.dest)
        if rendering is not None:
            rendering.result()
        end = perf_counter()
        print(
            f"Подготовка, пульс и разделение {split - start:.2f} с, анализ {notes - split:.2f} с, партитура {finish - notes:.2f} с, всего {end - start:.2f} с"
        )


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] in (
        "--bus",
        "--bus-with-voice",
        "--band",
        "--band-gaps",
    ):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "stems"))
        write_bus(sys.argv[1], Path(sys.argv[2]), sys.stdout.buffer)
    else:
        main()
