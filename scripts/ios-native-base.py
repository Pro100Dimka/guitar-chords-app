"""Create or verify a reusable unsigned iPhone archive's native identity."""

import argparse
import hashlib
import json
from pathlib import Path
import platform
import subprocess
import sys


def git(*args):
    return subprocess.check_output(("git", *args))


def native_identity():
    if json.loads(Path("package.json").read_text(encoding="utf-8")).get("codegenConfig"):
        raise ValueError("The app has its own codegen inputs, so its native base must be rebuilt")
    digest = hashlib.sha256()
    for entry in git("ls-tree", "-r", "-z", "HEAD").split(b"\0"):
        if not entry:
            continue
        metadata, path = entry.split(b"\t", 1)
        if metadata.startswith(b"100") and (
            path == b"index.js"
            or path.startswith(b"src/") and path.endswith((b".js", b".jsx", b".ts", b".tsx"))
        ):
            continue
        digest.update(entry + b"\0")
    return digest.hexdigest()


def archive_hash(archive):
    with archive.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def toolchain():
    if platform.machine() != "arm64":
        raise ValueError("An Apple Silicon runner is required for the iPhone native base")
    return {
        "xcode": subprocess.check_output(("xcodebuild", "-version"), text=True).strip(),
        "sdk": subprocess.check_output(
            ("xcrun", "--sdk", "iphoneos", "--show-sdk-build-version"), text=True
        ).strip(),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("record", "verify"))
    parser.add_argument("archive", type=Path)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--source")
    args = parser.parse_args()
    expected = {
        "schema": 1,
        "toolchain": toolchain(),
        "native": native_identity(),
        "sha256": archive_hash(args.archive),
        "source": git("rev-parse", "HEAD").decode().strip() if args.operation == "record" else args.source,
    }
    if args.operation == "record":
        args.manifest.write_text(json.dumps(expected, indent=2) + "\n", encoding="utf-8")
        return
    expected_match = json.loads(args.manifest.read_text(encoding="utf-8"))
    for name, value in expected.items():
        if expected_match.get(name) != value:
            raise ValueError(f"Native base metadata does not match {name}. Prepare a compatible iPhone native base.")
    print(f"Verified the Apple Silicon native archive from {args.source}.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
