"""Deploy from a fixed Git revision. Run with the Modal SDK from the project root."""
from pathlib import Path
import hashlib
import os
import subprocess
import tempfile

import modal

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
CACHE = Path.home() / ".cache/freetune-stems"
APP = modal.App("freetune-analysis")


def gpu_image(snapshot):
    stems = snapshot / "scripts/stems"
    crate = "android/song-fingerprint/"
    revision = subprocess.check_output(["git", "rev-parse", "--verify", "--end-of-options",
                                        os.getenv("FREETUNE_ENGINE_REV", "HEAD") + "^{commit}"],
                                       cwd=ROOT, text=True).strip()
    print("Engine revision", revision)
    sources = ["scripts/stems/" + name for name in (
        "separate.py core.rs guitars.rs fast_graph.py cleanup.py polish.py reflections.py "
        "guitar_parts.py profiles.py score.py score_midi.py score_xml.py features.rs "
        "observations.py pulse.py notation.py fretboard.py phrases.py mobile_score.py ios_score.py "
        "vocal_score.py vocal_boundaries.py"
    ).split()]
    sources += ["scripts/recognition-benchmark/" + name + ".py" for name in (
        "desktop_ensemble chord_spectrum consensus_review gaps_onsets gtp_pilot gtp_predict "
        "gtp_expand gtp_frontend gtp_ringing joint_guitar stem_gtp string_sweep strum_detector strum_fusion "
        "playing_position picking_run split_overtones lead_sustain guitar_conflicts rhythm_edition"
    ).split()]
    sources += [crate + name for name in (
        "Cargo.lock Cargo.toml models/beat-this/small0.nnef.tar models/basic-pitch/nmp.nnef.tar "
        "models/spatial-masks.txt models/lateral-voice.txt models/source-masks.txt"
    ).split()]
    sources += subprocess.check_output(["git", "ls-tree", "-r", "--name-only", revision,
                                        crate + "src", "scripts/stems/drum_score.py"], cwd=ROOT, text=True).splitlines()
    for name in ("weak_attacks", "joint_strums", "phrase_hand", "string_contact",
                 "strum_phrases", "return_strokes", "grip_synthesis", "drive_strums",
                 "stereo_roles", "stem_support", "stroke_voicing", "phrase_ranges",
                 "chord_register", "outer_voices", "muted_strokes", "stroke_attacks",
                 "chord_release", "held_voicing"):
        path = f"scripts/recognition-benchmark/{name}.py"
        if subprocess.check_output(["git", "ls-tree", revision, path], cwd=ROOT):
            sources.append(path)
    for path in sources:
        target = snapshot / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(subprocess.check_output(["git", "show", revision + ":" + path], cwd=ROOT))
    lib = hashlib.sha256((stems/"core.rs").read_bytes() + (stems/"guitars.rs").read_bytes()).hexdigest()[:16]
    graph = hashlib.sha256((stems/"fast_graph.py").read_bytes()).hexdigest()[:16]
    model = "7ce55792e2231c93"
    dense = CACHE / f"{model}-{graph}-dense.onnx"
    if not dense.is_file() and (ROOT/"scripts/stems/fast_graph.py").read_bytes().replace(b"\r\n", b"\n") == (stems/"fast_graph.py").read_bytes():
        local = hashlib.sha256((ROOT/"scripts/stems/fast_graph.py").read_bytes()).hexdigest()[:16]
        dense = CACHE / f"{model}-{local}-dense.onnx"
    if not dense.is_file():
        raise FileNotFoundError(dense)
    ensemble = CACHE / "pc-ensemble-v1"
    weights = ("1004eabb386670aa2336d9375019b0b0b502ac7a", "guitar-fl.pth",
               "guitar-gaps-paper-version-12200_iterations.pth", "strum.ckpt")
    for name in weights:
        if not (ensemble/name).is_file():
            raise FileNotFoundError(ensemble/name)
    return (modal.Image.from_registry("rust:1-bookworm", add_python="3.13").apt_install("ffmpeg")
            .pip_install("numpy==2.5.3", "onnxruntime-gpu[cuda,cudnn]==1.32.0", "nvidia-cublas>=13,<14")
            .pip_install("torch==2.11.0", "scipy==1.18.1")
            .add_local_dir(snapshot, "/opt/ft", copy=True)
            .run_commands("cd /opt/ft && mkdir -p cache/graph-tools/onnx && "
                          "rustc --edition=2021 --crate-type cdylib -O scripts/stems/core.rs "
                          f"-o cache/renderer-{lib}.so && CARGO_PROFILE_RELEASE_LTO=false "
                          "CARGO_TARGET_DIR=/tmp/ftbuild cargo build -q --locked --release "
                          "--manifest-path android/song-fingerprint/Cargo.toml --example stem_features "
                          "--features offline-chords -j 3 && cp /tmp/ftbuild/release/examples/stem_features "
                          "/usr/local/bin/stem_features")
            .add_local_dir(ensemble, "/opt/ft/cache/pc-ensemble-v1",
                           ignore=lambda path: path.name not in weights, copy=True)
            .add_local_file(ROOT/".local-models/phoneme.pt", "/opt/ft/.local-models/phoneme.pt", copy=True)
            .add_local_file(HERE/"runner.py", "/opt/ft/runner.py", copy=True)
            .run_commands("cd /opt/ft && OMP_NUM_THREADS=2 python runner.py --check")
            .add_local_file(CACHE/"six.onnx", "/opt/ft/cache/six.onnx")
            .add_local_file(dense, f"/opt/ft/cache/{model}-{graph}-dense.onnx"))


def process_song(audio: bytes, progress_key: str = ""):
    import gzip
    import os
    import site
    import subprocess
    import sys
    import tempfile
    import threading
    from pathlib import Path

    env = os.environ.copy()
    libs = [str(f) for p in site.getsitepackages() for f in Path(p).glob("nvidia/*/lib")]
    env.update(LD_LIBRARY_PATH=":".join(libs + [env.get("LD_LIBRARY_PATH", "")]),
               OMP_NUM_THREADS="4", RAYON_NUM_THREADS="8", OPENBLAS_NUM_THREADS="1")
    def report(percent):
        if progress_key:
            try:
                modal.Queue.from_name("freetune-progress-v1", create_if_missing=True).put(
                    percent, partition=progress_key, partition_ttl=180, block=False)
            except Exception:
                pass  # Reporting must never fail the analysis.

    with tempfile.TemporaryDirectory() as d:
        Path(d, "input").write_bytes(audio)
        try:
            with subprocess.Popen([sys.executable, "-u", "/opt/ft/runner.py"], cwd=d, env=env,
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                  encoding="utf-8", errors="replace") as child:
                watchdog = threading.Timer(117, child.kill)
                watchdog.start()
                try:
                    last = 0
                    for event in child.stdout:
                        event = event.strip()
                        # Weight the actual separation windows and the subsequent
                        # guitar/score milestones, never elapsed time.
                        if event.endswith("%") and event[:-1].isdigit():
                            value = min(70, int(event[:-1]) * 70 // 100)
                        elif event.startswith("Гитарные партии:"):
                            value = 80
                        elif event.startswith("Ритм и гитарные партии"):
                            value = 84
                        elif event.startswith("Распознавание гитар по аудио"):
                            value = 89
                        elif event.startswith("Проверка аппликатур"):
                            value = 97
                        else:
                            continue
                        if value >= last + 8:
                            report(value)
                            last = value
                    if child.wait() != 0:
                        return None
                finally:
                    watchdog.cancel()
            # Spawned calls have an 8 KiB inline limit. Pass only a receipt
            # through the call and expire unclaimed scores after thirty minutes.
            import secrets
            receipt = secrets.token_hex(24)
            scores = modal.Queue.from_name("freetune-scores-v1", create_if_missing=True)
            scores.put(gzip.compress(Path(d, "result.json").read_bytes()),
                       partition=receipt, partition_ttl=1800, block=False)
            return receipt
        except (subprocess.SubprocessError, OSError):
            return None
        finally:
            report(100)


def gateway_image(folder):
    subprocess.run(["node", str(HERE/"compile-catalog.cjs"), str(folder)], check=True, cwd=ROOT)
    return (modal.Image.from_registry("node:22-bookworm-slim", add_python="3.13")
            .run_commands("cd /root && npm install --no-audit --no-fund --ignore-scripts htmlparser2@10.0.0")
            .pip_install("fastapi[standard]>=0.120,<1", "python-multipart>=0.0.20", "mutagen==1.47.0")
            .add_local_dir(folder, "/root")
            .add_local_file(HERE/"catalog.py", "/root/catalog.py")
            .add_local_file(HERE/"gateway.py", "/root/gateway.py"))


def deploy(snapshot, catalog_folder):
    APP.function(image=gpu_image(snapshot), gpu="A100-40GB", cpu=(8, 8),
                          memory=(8192, 8192), max_containers=1, retries=0, timeout=120,
                          scaledown_window=2, block_network=True, serialized=True)(process_song)
    image = gateway_image(catalog_folder)
    engine = hashlib.sha256((HERE/"runner.py").read_bytes())
    for source in sorted(snapshot.rglob("*")):
        if source.is_file():
            engine.update(source.read_bytes())
    version = engine.hexdigest()

    @APP.function(image=image, cpu=(0.125, 0.5), memory=(512, 1536), max_containers=1,
                  scaledown_window=45, timeout=290, serialized=True)
    @modal.concurrent(max_inputs=8)
    @modal.asgi_app(label="freetune-analysis")
    def api():
        from gateway import create_api
        quota = modal.Dict.from_name("freetune-analysis-quota-v1", create_if_missing=True)
        worker = modal.Function.from_name("freetune-analysis", "process_song")
        return create_api(worker, quota, version)

    @APP.function(image=image, cpu=0.125, memory=512, timeout=120,
                  schedule=modal.Cron("15 3 * * *"), serialized=True)
    async def retain_quota():
        from gateway import retain_month
        store = modal.Dict.from_name("freetune-analysis-quota-v1")
        await retain_month(store)

    with modal.enable_output():
        APP.deploy()
    print("Endpoint", api.get_web_url())


if __name__ == "__main__":
    with (tempfile.TemporaryDirectory(dir=ROOT/"build") as folder,
          tempfile.TemporaryDirectory(dir=ROOT/"build") as catalog_folder):
        deploy(Path(folder), Path(catalog_folder))
