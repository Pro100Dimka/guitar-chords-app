#!/usr/bin/env python3
"""Stage the exact RNRepo XCFrameworks consumed by the CocoaPods plugin."""

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import plistlib
import shutil
from tempfile import TemporaryDirectory
from urllib.request import Request, urlopen
import zipfile


REGISTRY = "https://packages.rnrepo.org/releases/org/rnrepo/public"
REACT_NATIVE = "0.84.1"
WORKLETS = "0.7.4"
FRAMEWORKS = {
    "react-native-svg": (
        "15.15.3",
        "c88999f252d0362f7fa503e6e8ecc3f48b9611b7ff46ebca1b70002dc92c82b3",
        "c043cd2c11e98bcfe15c1f393638cdaa53dd8dca8865c13ca22e6944dcf2925c",
    ),
    "react-native-reanimated": (
        "4.2.2",
        "e58249b55728d79d22f1bfe4bd64957b8028e22cdbe04cbf9ef9746e2fb59c69",
        "c581d22e957db0564c48b1fdfa210545c8af556707f1a244f2182a4519755f0e",
    ),
    "react-native-worklets": (
        WORKLETS,
        "4bd01a9fdc3a4a7fc8bb82bd7cb6eab4ff5424480666cc85c5e6126e54c33008",
        "f2027af2a175273c576e89ea33ee82f79f6fe9f1701b620224b871749a8082fc",
    ),
}


def stage_framework(staging, package, version, configuration, checksum):
    worklets_suffix = f"-worklets{WORKLETS}" if package == "react-native-reanimated" else ""
    name = f"{package}-{version}-rn{REACT_NATIVE}{worklets_suffix}-{configuration.lower()}"
    url = f"{REGISTRY}/{package}/{version}/{name}.xcframework.zip"
    request = Request(url, headers={"User-Agent": "Mozilla/5.0 (FreeTune iOS CI)"})
    archive_path = staging / f"{name}.zip"
    with urlopen(request, timeout=45) as response, archive_path.open("wb") as archive:
        shutil.copyfileobj(response, archive)
    with archive_path.open("rb") as archive:
        if hashlib.file_digest(archive, "sha256").hexdigest() != checksum:
            raise ValueError(f"Unexpected SHA-256 for {name}")

    destination = staging / package / configuration
    with zipfile.ZipFile(archive_path) as archive:
        archive.extractall(destination)
    archive_path.unlink()

    framework, = destination.glob("*.xcframework")
    metadata = plistlib.loads((framework / "Info.plist").read_bytes())
    for library in metadata["AvailableLibraries"]:
        if (library["SupportedPlatform"] == "ios"
                and not library.get("SupportedPlatformVariant")
                and "arm64" in library["SupportedArchitectures"]):
            bundle = framework / library["LibraryIdentifier"] / library["LibraryPath"]
            binary = bundle / bundle.stem
            with binary.open("rb") as stream:
                if stream.read(8) != b"!<arch>\n":
                    raise ValueError(f"Expected a static library in {name}")
            print(f"Verified {name} ({library['LibraryIdentifier']})", flush=True)
            return
    raise ValueError(f"Missing iPhone arm64 binary in {name}")


def main():
    root = Path(__file__).resolve().parent.parent
    modules = root / "node_modules"
    expected = {"react-native": REACT_NATIVE}
    expected.update({package: data[0] for package, data in FRAMEWORKS.items()})
    for package, version in expected.items():
        metadata = json.loads((modules / package / "package.json").read_text(encoding="utf-8"))
        if metadata["version"] != version:
            raise ValueError(f"{package} must be {version} to use the pinned iOS frameworks")

    # Prepare the whole set before making it visible to CocoaPods. Keep the
    # staging directory on the same filesystem as the plugin's cache paths.
    with TemporaryDirectory(prefix=".freetune-xcframeworks-", dir=modules) as temporary:
        staging = Path(temporary)
        with ThreadPoolExecutor(max_workers=3) as pool:
            pending = [
                pool.submit(stage_framework, staging, package, version, configuration, checksum)
                for package, (version, debug, release) in FRAMEWORKS.items()
                for configuration, checksum in (("Debug", debug), ("Release", release))
            ]
            for framework in pending:
                framework.result()
        for package in FRAMEWORKS:
            (staging / package).rename(modules / package / ".rnrepo-cache")


if __name__ == "__main__":
    main()
