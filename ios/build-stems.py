"""Stage pinned device/simulator runtimes and the shared model for Xcode."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent
SRC = ROOT.parent / "scripts" / "stems"
CACHE = Path.home() / ".cache" / "freetune-stems" / "apple"
sys.path.insert(0, str(SRC))
import mobile_bundle
MODULES = ["ios_score", *mobile_bundle.MODULES]
WHEELS = {
    "arm64_iphoneos": "d451e3281b8e2709bb85c6857c83b3c1797f930971b6bbff7f57469d3958e16e",
    "arm64_iphonesimulator": "154285250704dd82f8a5b53633eebe381f6eb56d232780291ac180e12a7ea0b1",
    "x86_64_iphonesimulator": "4348588dc2e8e736c308082453d37b083c461a66f9bdafc123472f899140cf7b",
}


def fetch(name, url, digest):
    path = CACHE / name
    if not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
            data = Path(tmp) / name
            urllib.request.urlretrieve(url, data)
            if hashlib.sha256(data.read_bytes()).hexdigest() != digest:
                raise ValueError(f"Checksum mismatch for {name}")
            os.replace(data, path)
    return path


def framework(app, path, base):
    # CPython's AppleFrameworkLoader resolves these two app-relative paths.
    name = ".".join((*path.parent.relative_to(base).parts, path.name.split(".")[0]))
    folder = app / "Frameworks" / (name + ".framework")
    folder.mkdir(parents=True, exist_ok=True)
    binary = folder / name
    marker = path.with_suffix(".fwork")
    marker.write_text(binary.relative_to(app).as_posix(), encoding="utf8")
    (folder / (name + ".origin")).write_text(marker.relative_to(app).as_posix(), encoding="utf8")
    path.replace(binary)
    binary.chmod(0o755)
    info = dict(CFBundleExecutable=name, CFBundleName=name, CFBundlePackageType="FMWK",
                CFBundleIdentifier="org.freetune.python." + name.replace("_", "-"),
                CFBundleShortVersionString="1.0", CFBundleVersion="1",
                CFBundleInfoDictionaryVersion="6.0", MinimumOSVersion="15.1")
    (folder / "Info.plist").write_bytes(plistlib.dumps(info))
    return folder


def runtime_assets(arch, platform):
    key = arch + "_" + platform
    with ThreadPoolExecutor(max_workers=3) as pool:
        py = pool.submit(fetch, "python.tar.gz", "https://github.com/beeware/Python-Apple-support/releases/"
                         "download/3.13-b7/Python-3.13-iOS-support.b7.tar.gz",
                         "74968871eef4b9ccdc5ca8b3772921afe55166f63293a4ba3d9a7ac5254da972")
        ort = pool.submit(fetch, "ort.zip", "https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/"
                          "1.24.3/microsoft.ml.onnxruntime.1.24.3.nupkg",
                          "e4ab3b236c1b803e1e7167fe9a75caa1b82a2fd4ae82abbd130937c07517bcdb")
        wheel = pool.submit(fetch, key + ".whl", "https://pypi.anaconda.org/beeware/simple/numpy/2.5.2.post1/"
                            f"numpy-2.5.2.post1-cp313-cp313-ios_13_0_{key}.whl", WHEELS[key])
        return py.result(), ort.result(), wheel.result()


def runtime_file(path):
    """Filter build and test inputs before converting extensions to frameworks."""
    # Embedded iOS has no Tk backend, interactive help console or package installer.
    if path.parts[0] in {"ensurepip", "idlelib", "tkinter", "turtle.py", "turtledemo"}:
        return False
    if path == Path("pydoc_data/topics.py"):
        return False
    if path.parent == Path("lib-dynload") and path.suffix == ".so":
        module = path.name.split(".")[0]
        return not (module.startswith("_test") or module in {
            "_ctypes_test", "_xxtestfuzz", "xxlimited", "xxlimited_35", "xxsubtype",
        })
    if path.parts[:1] == ("numpy",):
        if path.suffix in {".pyi", ".pxd"} or path.parts[1:2] == ("_pyinstaller",):
            return False
        if path.as_posix() in {"numpy/conftest.py", "numpy/testing/print_coercion_tables.py"}:
            return False
        if path.parent == Path("numpy/_core") and path.suffix == ".so":
            return not path.name.split(".")[0].endswith("_tests")
    return True


def stage(app, link, arch, platform):
    variant = "ios-arm64" if platform == "iphoneos" else "ios-arm64_x86_64-simulator"
    py, ort, wheel = runtime_assets(arch, platform)
    link.mkdir(exist_ok=True, parents=True)
    with zipfile.ZipFile(ort) as outer, zipfile.ZipFile(io.BytesIO(
            outer.read("runtimes/ios/native/onnxruntime.xcframework.zip"))) as z:
        prefix = "onnxruntime.xcframework/" + variant + "/"
        for name in z.namelist():
            if name.startswith(prefix) and not name.endswith("/"):
                dst = link / name[len(prefix):]
                dst.parent.mkdir(parents=True, exist_ok=True)
                dst.write_bytes(z.read(name))
    home = app / "StemPython"
    lib = home / "lib/python3.13"
    with tarfile.open(py) as archive:
        prefix = "Python.xcframework/" + variant + "/"
        for entry in archive:
            if not entry.isfile() or not entry.name.startswith(prefix):
                continue
            rel = Path(entry.name[len(prefix):])
            if rel.parts[0] == "Python.framework":
                dst = link / rel
            elif rel.parts[:2] == ("lib", "python3.13") and "test" not in rel.parts:
                if not runtime_file(rel.relative_to("lib/python3.13")):
                    continue
                dst = home / rel
            else:
                continue
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(archive.extractfile(entry).read())
    python = app / "Frameworks/Python.framework"
    python.mkdir(parents=True, exist_ok=True)
    for name in ["Python", "Info.plist"]:
        shutil.copyfile(link / "Python.framework" / name, python / name)
    (python / "Python").chmod(0o755)
    with zipfile.ZipFile(wheel) as z:
        for item in z.namelist():
            path = Path(item)
            if "tests" not in path.parts and path.suffix not in {".pyc", ".h", ".a"} and runtime_file(path):
                z.extract(item, lib)
    frameworks = [python]
    for path in list(lib.rglob("*.so")):
        base = lib / "lib-dynload" if path.parent.name == "lib-dynload" else lib
        frameworks.append(framework(app, path, base))
    mobile_bundle.stage(lib, MODULES)
    return frameworks


def model_asset():
    version = hashlib.sha256(b"external-fft-parity-v1")
    for name in ("android_graph.py", "fast_graph.py", "separate.py"):
        version.update((SRC / name).read_bytes())
    asset = CACHE / (version.hexdigest() + ".onnx")
    if not asset.exists():
        env = CACHE / f"graph-env-{sys.version_info.major}.{sys.version_info.minor}"
        python = env / "bin/python"
        if not python.exists():
            subprocess.run([sys.executable, "-m", "venv", env], check=True)
        packages = ("numpy==2.2.6", "onnx==1.19.1")
        if sys.version_info < (3, 10):
            packages = ("numpy==2.0.2", "onnx==1.17.0")
        elif sys.version_info >= (3, 14):
            packages = ("numpy==2.5.3", "onnx==1.23.2")
        subprocess.run([python, "-m", "pip", "install", *packages], check=True)
        subprocess.run([python, SRC / "android_graph.py", asset, "--parity"], check=True)
    return asset, version


def stage_coreml(app, version):
    """Opt-in local device experiment. Never package a probe in a release."""
    source = os.environ.get("FREETUNE_COREML_PROBE")
    assets = ("frontend.onnx", "network.onnx", "padding.onnx")
    if not source:
        # A local incremental build may be reusing the previous debug bundle.
        for name in assets:
            (app / ("ft-" + name)).unlink(missing_ok=True)
        return
    if os.environ.get("CONFIGURATION") != "Debug" or os.environ.get("PLATFORM_NAME") != "iphoneos":
        raise ValueError("FREETUNE_COREML_PROBE requires a Debug iPhone device build")
    folder = Path(source)
    checksums = plistlib.loads((folder / "probe.plist").read_bytes())
    version.update(b"coreml-probe-v1")
    version.update((ROOT / "StemCoreML.hpp").read_bytes())
    for name in assets:
        path = folder / name
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if checksums.get(name) != digest:
            raise ValueError("Mismatched HTDemucs probe: " + name)
        version.update(digest.encode())
    for name in assets:
        shutil.copyfile(folder / name, app / ("ft-" + name))


def model(app):
    asset, version = model_asset()
    shutil.copyfile(asset, app / "htdemucs.onnx")
    stage_coreml(app, version)
    for file in [Path(__file__), SRC / "mobile_bundle.py", ROOT / "OfflineChordAnalysis.swift", ROOT / "LocalMusicPicker.swift", ROOT / "StemEngine.mm",
                 *(SRC / (name + ".py") for name in MODULES),
                 *(SRC / name for name in ("core.rs", "guitars.rs")),
                 *sorted((ROOT.parent / "android/song-fingerprint/src").glob("*.rs"))]:
        version.update(file.read_bytes())
    (app / "stem-version.txt").write_text(version.hexdigest())


def wait_for_prefetch():
    result = os.environ.get("FREETUNE_STEM_PREFETCH_RESULT")
    pid = os.environ.get("FREETUNE_STEM_PREFETCH_PID")
    if not result or not pid:
        return
    while not Path(result).is_file():
        try:
            os.kill(int(pid), 0)
        except ProcessLookupError:
            return
        time.sleep(0.2)


def main():
    CACHE.mkdir(parents=True, exist_ok=True)
    if sys.argv[1:] == ["--prepare-iphone-assets"]:
        runtime_assets("arm64", "iphoneos")
        model_asset()
        return
    wait_for_prefetch()
    target = Path(os.environ["TARGET_BUILD_DIR"]) / os.environ["WRAPPER_NAME"]
    link = Path(os.environ["BUILT_PRODUCTS_DIR"]) / "stem-runtime"
    platform = os.environ["PLATFORM_NAME"]
    arch = os.environ["ARCHS"].split()[0]
    frameworks = stage(target, link, arch, platform)
    model(target)
    if os.environ.get("CODE_SIGNING_ALLOWED") != "NO":
        for fw in frameworks:
            subprocess.run(["codesign", "--force", "--sign",
                            os.environ.get("EXPANDED_CODE_SIGN_IDENTITY") or "-",
                            "--timestamp=none", fw], check=True)


if __name__ == "__main__":
    main()
