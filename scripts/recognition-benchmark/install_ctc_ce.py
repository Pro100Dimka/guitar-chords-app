"""Install local Direct vocal inference files. Run once from the desktop Python."""
import hashlib
from urllib.request import urlopen

from ctc_notes import HASHES, ROOT

REVISION = "320a89537b35559801cc58f9732b3ff9354506b2"
SOURCE = f"https://raw.githubusercontent.com/york135/CTC_CE_for_AST/{REVISION}/"
DRIVE = "https://drive.usercontent.google.com/download?export=download&confirm=t&id="
FILES = {
    "ctc.yaml": DRIVE + "1WoFbkegTLF_JOKpKdUhdM9sZw6Y7RCbj",
    "ctc.pt": DRIVE + "1TiUq_rljXoM5CZriJ78vZGACkmlKrqt4",
}


def install():
    for name, expected in HASHES.items():
        path = ROOT / name
        if path.exists():
            if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
                raise ValueError(f"Refusing to overwrite {path}")
            continue
        with urlopen(FILES.get(name, SOURCE + name), timeout=60) as response:
            data = response.read()
        if name == "predictor.py":
            # h5py is imported but never referenced by the upstream module.
            data = data.replace(b"import torch, h5py", b"import torch", 1)
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError(f"Unexpected CTC-CE download: {name}")
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as stream:
            stream.write(data)


if __name__ == "__main__":
    install()
