"""Hash exactly the PCM consumed by the native analyzer."""

import csv
import hashlib
import sys
from pathlib import Path

from run_audio import tasks


def main():
    paths = {
        "GuitarSet": "gset",
        "GAPS": "gaps",
        "EGSet12": "electric",
        "synth": "synth",
    }
    rows = []
    for key, split, dataset in sorted(tasks()):
        p = Path(paths[dataset], key + ".pcm")
        with p.open("rb") as f:
            digest = hashlib.file_digest(f, "sha256").hexdigest()
        rows.append([dataset, split, key, p.stat().st_size // 2, digest])
    if len(rows) != 486:
        raise ValueError(f"Expected 486 PCM inputs, got {len(rows)}")
    output = csv.writer(sys.stdout, lineterminator="\n")
    output.writerow(["dataset", "split", "id", "samples_at_16000", "pcm_sha256"])
    output.writerows(rows)


if __name__ == "__main__":
    main()
