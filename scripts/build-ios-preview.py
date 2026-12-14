"""Build an unsigned, local-test iPhone IPA from a compatible native archive."""

import argparse
import copy
import hashlib
import json
import plistlib
import subprocess
import tempfile
import time
import zipfile
from pathlib import Path, PurePosixPath


ROOT = Path(__file__).resolve().parents[1]
APP = "Payload/freetune.app/"
HERMES_MAGIC = bytes.fromhex("c61fbc03c103191f")
JS_SUFFIXES = {".js", ".jsx", ".ts", ".tsx", ".json"}


def command(*args):
    return subprocess.check_output(args, cwd=ROOT)


def changed_paths(commit):
    tracked = command("git", "diff", "--no-renames", "--name-only", "-z", commit)
    untracked = command("git", "ls-files", "--others", "--exclude-standard", "-z")
    return set((tracked + untracked).decode("utf-8").strip("\0").split("\0")) - {""}


def is_preview_input(path):
    return path == "index.js" or (
        path.startswith("src/") and PurePosixPath(path).suffix in JS_SUFFIXES
    )


def require_compatible_source(commit):
    unrelated = {
        "scripts/build-ios-preview.py",
        "android/app/build.gradle",
        "sideloadlydaemon.log",
        "scripts/create-song-preview-plan.cjs",
        "scripts/prepare-lyrics-draft.py",
        "scripts/preview-song-lyrics.cjs",
        "scripts/render-song-preview.py",
        "scripts/test-local-rhythm.py",
        "scripts/recognition-benchmark/score.cjs",
        "scripts/verify-accompaniment-audio.py",
    }
    changed = changed_paths(commit)
    blocked = sorted(
        path
        for path in changed
        if path not in unrelated
        # Desktop scoring/diagnostic tools are not embedded in the app.
        and not path.startswith(("docs/", "__tests__/", "server/", "scripts/recognition-benchmark/"))
        and not is_preview_input(path)
    )
    if blocked:
        raise ValueError("A fresh iPhone archive is required for:\n  " + "\n  ".join(blocked))
    return {
        path: hashlib.sha256((ROOT / path).read_bytes()).digest()
        if (ROOT / path).is_file() else None
        for path in changed if is_preview_input(path)
    }


def require_installed_versions():
    lock = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))
    for package in ("react-native", "hermes-compiler", "metro", "@react-native/metro-config"):
        relative = "node_modules/" + package
        installed = json.loads((ROOT / relative / "package.json").read_text(encoding="utf-8"))
        if installed["version"] != lock["packages"][relative]["version"]:
            raise ValueError(f"{package} does not match package-lock.json. Run npm ci.")


def compile_bundle(work, diagnostics=False, native_identity=b""):
    js = work / "index.jsbundle"
    assets = work / "resources"
    assets.mkdir()
    subprocess.run(
        [
            "node", str(ROOT / "node_modules/react-native/cli.js"), "bundle",
            "--entry-file", "index.js", "--platform", "ios", "--dev", "false",
            "--minify", "false", "--bundle-output", str(js),
            "--assets-dest", str(assets),
        ],
        cwd=ROOT,
        check=True,
    )
    if diagnostics:
        import hashlib
        bundle = js.read_bytes()
        token = hashlib.sha256(native_identity + bundle).hexdigest()
        prelude = f'globalThis.__FREETUNE_DIAGNOSTIC_BUNDLE__ = "{token}";\n'
        js.write_bytes(prelude.encode("utf-8") + bundle)
        print(f"One-import diagnostics bundle SHA256: {token}", flush=True)
    compiler = ROOT / "node_modules/hermes-compiler/hermesc/win64-bin/hermesc.exe"
    hbc = work / "main.jsbundle"
    subprocess.run([str(compiler), "-emit-binary", "-O", "-out", str(hbc), str(js)], check=True)
    resources = {
        file.relative_to(assets).as_posix(): file
        for file in assets.rglob("*")
        if file.is_file()
    }
    if any(not name.startswith("assets/") for name in resources):
        raise ValueError("Metro emitted a resource outside the iOS asset directory.")
    return hbc, resources


def package_preview(base, output, manifest, diagnostics=False):
    source = manifest["source"]
    changed = require_compatible_source(source)
    require_installed_versions()
    output.parent.mkdir(parents=True, exist_ok=True)
    if base.resolve() == output.resolve():
        raise ValueError("The output must differ from the native baseline.")

    with zipfile.ZipFile(base) as original, tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        files = original.namelist()
        if len(set(files)) != len(files) or any(
            name.startswith("/") or ".." in PurePosixPath(name).parts for name in files
        ):
            raise ValueError("Unexpected archive entries.")
        if APP + "embedded.mobileprovision" in files or any(
            name.startswith(APP + "_CodeSignature/") for name in files
        ):
            raise ValueError("Use an unsigned CI device IPA.")
        plist = plistlib.loads(original.read(APP + "Info.plist"))
        if (
            plist["CFBundleIdentifier"] != "com.freetune"
            or plist["CFBundleSupportedPlatforms"] != ["iPhoneOS"]
            or plist["CFBundleVersion"] != manifest["build"]
        ):
            raise ValueError("IPA identity differs from the CI device manifest.")
        version = original.read(APP + "main.jsbundle")[:12]
        if not version.startswith(HERMES_MAGIC):
            raise ValueError("The baseline must contain a Hermes release bundle.")

        started = time.perf_counter()
        work = Path(tmp)
        native_identity = hashlib.sha256(original.read(APP + plist["CFBundleExecutable"])).digest() if diagnostics else b""
        bundle, resources = compile_bundle(work, diagnostics, native_identity)
        print(f"Metro and Hermes: {time.perf_counter() - started:.1f}s", flush=True)
        if bundle.read_bytes()[:12] != version:
            raise ValueError("Hermes bytecode version differs from the native runtime.")
        if changed != require_compatible_source(source):
            raise ValueError("Workspace inputs changed during bundling. Run again.")

        temporary = work / "preview.ipa"
        replacements = {APP + "main.jsbundle": bundle}
        replacements.update({APP + name: file for name, file in resources.items()})
        # Preserve native ZIP metadata, including executable and symlink modes.
        with zipfile.ZipFile(temporary, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as result:
            for entry in original.infolist():
                if entry.filename == APP + "main.jsbundle" or entry.filename.startswith(APP + "assets/"):
                    continue
                result.writestr(copy.copy(entry), original.read(entry), compresslevel=1)
            for name, file in replacements.items():
                result.write(file, name)
        with zipfile.ZipFile(temporary) as result:
            if result.getinfo(APP + plist["CFBundleExecutable"]).CRC != original.getinfo(
                APP + plist["CFBundleExecutable"]
            ).CRC:
                raise ValueError("Native executable changed in the preview IPA.")
            bad = result.testzip()
            if bad:
                raise ValueError(f"Invalid preview IPA entry: {bad}")
        temporary.replace(output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path, help="Directory of the unsigned CI device artifact")
    parser.add_argument("--output", type=Path, default=ROOT / "build/ios-preview/FreeTune-preview.ipa")
    parser.add_argument("--diagnostics", action="store_true", help="Capture the first accepted import once per native/JS preview in this app container")
    args = parser.parse_args()
    lines = (args.baseline / "ios-release-manifest.txt").read_text(encoding="utf-8").splitlines()
    header = dict(line.split("=", 1) for line in lines[:2])
    if len(lines) < 7 or header.get("signing") != "unsigned; distribution export and validation required":
        raise ValueError("Expected a CI unsigned device manifest.")
    started = time.perf_counter()
    package_preview(
        args.baseline / "FreeTune-unsigned-device.ipa",
        args.output.resolve(),
        {"source": header["source"], "build": lines[6]},
        diagnostics=args.diagnostics,
    )
    print(f"Preview IPA: {args.output.resolve()} ({time.perf_counter() - started:.1f}s)")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, zipfile.BadZipFile, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
