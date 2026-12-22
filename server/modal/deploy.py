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


def direct_snapshot(snapshot, revision):
    """Collect only tracked dependencies reachable from Direct, including lazy imports."""
    import ast
    import io
    import zipfile

    folders = ("scripts/stems", "scripts/recognition-benchmark")
    raw = subprocess.check_output(["git", "archive", "--format=zip", revision, *folders,
                                   "scripts/audio_asset_codec.py"], cwd=ROOT)
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        modules = {Path(f).stem: f for f in archive.namelist()
                   if f.endswith(".py") and str(Path(f).parent.as_posix()) in (*folders, "scripts")}
        # prepare_gtp injects the frontend import into the upstream model at runtime.
        pending = ["gtp_frontend", "direct_cli", "mobile_score", "separate", "vocal_boundaries"]
        files = {"scripts/stems/core.rs", "scripts/stems/guitars.rs"}
        while pending:
            path = modules.get(pending.pop())
            if not path or path in files:
                continue
            files.add(path)
            for node in ast.walk(ast.parse(archive.read(path), filename=path)):
                if isinstance(node, ast.Import):
                    pending.extend(item.name.split(".")[0] for item in node.names)
                if isinstance(node, ast.ImportFrom) and node.module:
                    pending.append(node.module.split(".")[0])
        for path in sorted(files):
            target = snapshot / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.read(path))


def gpu_image(snapshot):
    stems = snapshot / "scripts/stems"
    revision = subprocess.check_output(["git", "rev-parse", "--verify", "--end-of-options",
                                        os.getenv("FREETUNE_ENGINE_REV", "HEAD") + "^{commit}"],
                                       cwd=ROOT, text=True).strip()
    print("Engine revision", revision)
    direct_snapshot(snapshot, revision)
    lib = hashlib.sha256((stems/"core.rs").read_bytes() + (stems/"guitars.rs").read_bytes()).hexdigest()[:16]
    graph = hashlib.sha256((stems/"fast_graph.py").read_bytes()).hexdigest()[:16]
    model = "7ce55792e2231c93"
    dense = CACHE / f"{model}-{graph}-dense.onnx"
    if not dense.is_file() and (ROOT/"scripts/stems/fast_graph.py").read_bytes().replace(b"\r\n", b"\n") == (stems/"fast_graph.py").read_bytes():
        local = hashlib.sha256((ROOT/"scripts/stems/fast_graph.py").read_bytes()).hexdigest()[:16]
        dense = CACHE / f"{model}-{local}-dense.onnx"
    if not dense.is_file():
        raise FileNotFoundError(dense)
    image = (modal.Image.from_registry("rust:1-bookworm", add_python="3.13").apt_install("ffmpeg")
             .pip_install("numpy==2.5.3", "onnxruntime-gpu[cuda,cudnn]==1.32.0", "nvidia-cublas>=13,<14")
             .pip_install("torch==2.11.0", "scipy==1.18.1")
             .pip_install("bs-roformer==0.3.1", "rotary-embedding-torch==0.6.5",
                          "einops==0.8.2", "soundfile==0.14.0")
             .run_commands("mkdir -p /opt/ft/cache/graph-tools/onnx /root/.cache && "
                           "ln -s /opt/ft/cache /root/.cache/freetune-stems"))
    for name in ("pc-ensemble-v1/1004eabb386670aa2336d9375019b0b0b502ac7a",
                 "pc-ensemble-v1/guitar-fl.pth", "pc-ensemble-v1/guitar-gaps-paper-version-12200_iterations.pth",
                 "pc-ensemble-v1/strum.ckpt", "lead-roformer/lead-3.2232.ckpt", "yamnet.onnx"):
        image = image.add_local_file(CACHE/name, "/opt/ft/cache/" + name, copy=True)
    return (image.pip_install("torchcrepe==0.0.24", "torchaudio==2.11.0", "torch==2.11.0",
                              "numpy==2.5.3", "scipy==1.18.1")
            .add_local_file(ROOT/".local-models/phoneme.pt", "/opt/ft/.local-models/phoneme.pt", copy=True)
            .add_local_dir(snapshot, "/opt/ft", copy=True)
            .add_local_file(HERE/"runner.py", "/opt/ft/runner.py", copy=True)
            .run_commands("cd /opt/ft && rustc --edition=2021 --crate-type cdylib -O scripts/stems/core.rs "
                          f"-o cache/renderer-{lib}.so && OMP_NUM_THREADS=2 python runner.py --check")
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
    import time
    started = time.monotonic()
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
                        if event.startswith("FT_FAILURE "):
                            print(event, flush=True)
                            continue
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
                        print("Analysis exit", child.returncode, "progress", last, flush=True)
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
            if progress_key:
                try:
                    elapsed = int(time.monotonic() - started) + 1
                    modal.Dict.from_name("freetune-analysis-quota-v1").put(("elapsed", progress_key), elapsed)
                except Exception:
                    pass  # A missing report keeps the full reservation.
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
