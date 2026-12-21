"""Overlap CPU-only work with GPU source separation."""

import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from time import perf_counter


def stems(x, net, labels):
    import numpy as np
    import separate

    n = separate.N
    slots = [separate.LABELS.index(label) for label in labels]
    out = np.empty((len(labels), len(x), 2), "f")
    count = 1 + int(np.ceil(max(0, len(x) - n) / (n * 0.9)))
    end = 0
    for start in np.linspace(0, max(0, len(x) - n), count, dtype=int):
        block = np.zeros((1, 2, n), "f")
        raw = x[start : start + n]
        block[0, :, : len(raw)] = raw.T
        outputs = net.run(None, {"mix": block})
        y = outputs[0]
        if len(outputs) > 1:
            with ThreadPoolExecutor(4) as workers:
                separate.add_spectrum(y, outputs[1], workers, separate.library())
        separate.validate_prediction(y)
        part = y[0, slots, :, : len(raw)].transpose(0, 2, 1)
        overlap = end - start
        if overlap:
            a = np.linspace(0, 1, overlap, dtype="f")[:, None]
            out[:, start:end] *= 1 - a
            out[:, start:end] += a * part[:, :overlap]
        end = start + len(raw)
        out[:, start + overlap : end] = part[:, overlap:]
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
        if mode == "--band":
            labels.append("Ударные")
        layers = stems(mix, network, labels)
    stream.write(memoryview(layers[0]).cast("B"))
    for layer in layers[1:]:
        stream.write(memoryview(layer.mean(axis=1, dtype="<f4")).cast("B"))


def split_guitar(song, with_voice=False, band=False):
    python = Path.home() / ".cache/freetune-stems/venv/Scripts/python.exe"
    script = Path(__file__).resolve()
    mode = "--bus-with-voice" if with_voice else "--bus"
    if band:
        mode = "--band"
    data = subprocess.check_output(
        [str(python), "-X", "utf8", str(script), mode, str(song)], timeout=90
    )
    import numpy as np

    raw = np.frombuffer(data, "<f4")
    if band:
        n = len(raw) // 4
        return raw[: 2 * n].reshape(n, 2), raw[2 * n : 3 * n], raw[3 * n :]
    if with_voice:
        n = len(raw) // 3
        return raw[: 2 * n].reshape(n, 2), raw[2 * n :]
    return raw.reshape(-1, 2)


def main():
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("song", type=Path, nargs="?")
    parser.add_argument("dest", type=Path, nargs="?")
    parser.add_argument("--audio", action="store_true")
    parser.add_argument(
        "--vocals", action="store_true", help="Include vocal guitar and drums"
    )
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
    args = parser.parse_args()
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
    with ThreadPoolExecutor(3 if args.lead_mask else 2) as pool:
        bus = pool.submit(split_guitar, args.song, args.check_lead, args.vocals)
        from direct_guitar import export_score, load_model, observe, performance, torch
        from guitar_attack_preview import read
        from tabs_preview import recordings
        from tonal_context import context

        torch.set_num_threads(2)
        samples = pool.submit(recordings) if args.audio else None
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
            from direct_band import percussion

            raw, voice, drums = raw
            drum_task = pool.submit(percussion, drums)
        elif args.check_lead:
            raw, voice = raw
        if args.vocals:
            from direct_voice import analyse

            singing = pool.submit(analyse, voice)
        if args.check_lead:
            from misplaced_lead import confirm, follow_tail, scan

            candidate = pool.submit(scan, voice, with_source=True)
        mask = None

        def start_mask():
            nonlocal mask
            if separator is not None:
                from lead_mask import separate_roles

                mask = pool.submit(separate_roles, raw, *separator.result())

        obs = observe(raw, model, on_shared=start_mask)
        if args.vocals:
            obs["singing"] = singing
            obs["percussion"] = drum_task
        del model
        if "sources" not in obs:
            from harmonic_line import masked_phrases, select, spans

            # Trace the original contour while the GPU estimates the roles.
            # Both jobs read the same audio as the sequential path.
            obs["primary_task"] = pool.submit(lambda: select(spans(obs["stereo"])))
            if mask is not None:
                obs["mask_task"] = mask
                links = obs["lead_links"] = []
                obs["phrase_task"] = pool.submit(
                    lambda: masked_phrases(mask.result(), links=links)
                )
        separator = None  # Release the model after scheduling any shared-bus work.
        obs["check_strings"] = args.check_strings
        if "sources" in obs:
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

        export_score(obs, ctx, args.dest, args.song.stem, on_arranged=render)
        finish = perf_counter()
        print(args.dest)
        if rendering is not None:
            rendering.result()
        end = perf_counter()
        print(
            f"Подготовка, пульс и разделение {split - start:.2f} с, анализ {notes - split:.2f} с, партитура {finish - notes:.2f} с, ожидание MP3 после XML {end - finish:.2f} с, всего {end - start:.2f} с"
        )


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] in ("--bus", "--bus-with-voice", "--band"):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "stems"))
        write_bus(sys.argv[1], Path(sys.argv[2]), sys.stdout.buffer)
    else:
        main()
